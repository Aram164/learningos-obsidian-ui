#!/usr/bin/env python3
"""Install the LearningOS Obsidian interface into a vault (idempotent).

    python3 install.py --accepted-artifact PATH --validate-run ID --ui-run ID
        # default/recommended: install a receipt-bound hosted release
    python3 install.py --local-build                 # local dev build -> ../repository
    python3 install.py --local-build --vault PATH    # into another vault (e.g. fixture-vault)
    python3 install.py --local-build --dry-run       # print actions only
    python3 install.py --local-build --ecosystem     # + pinned AI/search/OCR/PDF plugins

What it does (and nothing else):
  1. MERGES the managed safety keys of vault-config/app.json into
     <vault>/.obsidian/app.json (user settings survive; ours win on conflict).
  1b. MERGES the managed core-plugin states of vault-config/core-plugins.json
     (Web Viewer on, Daily Notes off, …) — unnamed core plugins are untouched.
  2. Enables the LearningOS plugin (and curated ecosystem when requested).
  3. Copies exactly the files declared in plugin-assets.json
     -> <vault>/.obsidian/plugins/learningos-ui/, verifying each by sha256.
     Before any vault file is touched it refuses the whole install if that
     directory holds an entry the manifest does not account for, and it never
     deletes, moves, or quarantines such an entry.
  4. Copies bases/*.base -> <vault>/bases/.
  5. VERIFIES (never edits) that the core .gitignore covers .obsidian/,
     /bases/ and /.trash/ — the installer must not touch core-tracked files.
  6. Optionally downloads checksum-pinned Agentic Copilot, Omnisearch, Text
     Extractor, and PDF++; MERGES LearningOS safety/indexing keys while keeping
     other plugin preferences.
  7. Runs `los.py status` as a smoke test of the CLI gateway.

The UI test suite runs FIRST and a failure aborts the install (CLAUDE.md hard
rule 8). Missing Node is a hard failure unless `--skip-tests` is explicitly
chosen; `--node /absolute/path` supports bundled runtimes.

Boundary (core ADR-006): everything written lands at gitignored paths; the
core repository's tracked tree is never modified from here.
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import tomllib
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN_ID = "learningos-ui"

MANIFEST_KEYS = {"schema_version", "type", "shipped", "vault_owned"}
MANIFEST_TYPE = "learningos-ui-plugin-assets"

_SAFE_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_GIT_ENV_STRIP = ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR")


def _clean_git_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    """Return an environment stripped of external Git repo and observation overrides."""
    env = {
        key: value
        for key, value in os.environ.items()
        if key not in _GIT_ENV_STRIP and not key.startswith("LOS_OBSERVATIONS")
    }
    if extra:
        env.update(extra)
    return env


def _sync_fd(descriptor: int) -> None:
    """Flush file or directory descriptor durably (F_FULLFSYNC on macOS)."""
    if hasattr(fcntl, "F_FULLFSYNC"):
        fcntl.fcntl(descriptor, fcntl.F_FULLFSYNC)
        return
    os.fsync(descriptor)


def _validate_plugin_id(plugin_id: str) -> str:
    if (not isinstance(plugin_id, str)
            or not plugin_id
            or plugin_id in {".", ".."}
            or not _SAFE_SEGMENT_RE.fullmatch(plugin_id)):
        sys.exit(f"install: invalid plugin id {plugin_id!r}; refusing write")
    return plugin_id


def _validate_filename(filename: str) -> str:
    if (not isinstance(filename, str)
            or not filename
            or filename in {".", ".."}
            or "/" in filename
            or "\\" in filename
            or Path(filename).name != filename):
        sys.exit(f"install: invalid asset filename {filename!r}; refusing write")
    return filename
INSTALL_TRANSACTION = ".learningos-ui-install-transaction.json"
INSTALL_TRANSACTION_TYPE = "learningos-ui-install-transaction"
INSTALL_PLAN = "plan.json"
INSTALL_PLAN_TYPE = "learningos-ui-install-plan"
INSTALL_WORKSPACE_PREFIX = f".{PLUGIN_ID}-install-"


def log(msg: str) -> None:
    print(f"install: {msg}")


class PluginAssetsError(Exception):
    """A plugin install invariant could not be proven."""


class PluginRecoveryError(PluginAssetsError):
    """Recovery changed live state or transaction evidence before failing."""


class IncompleteTransactionMarker(PluginAssetsError):
    """The marker owner died before publishing one complete JSON document."""


def _check_names(values: object, field: str) -> list[str]:
    if not isinstance(values, list) or not values:
        raise PluginAssetsError(f"{field} must be a non-empty array")
    for value in values:
        if not isinstance(value, str) or not value.strip():
            raise PluginAssetsError(f"{field} entries must be non-empty strings")
        if "/" in value or "\\" in value:
            raise PluginAssetsError(f"{field} entry {value!r} must be a bare filename")
        if value in {".", ".."}:
            raise PluginAssetsError(f"{field} entry {value!r} is a path component")
    if len(set(values)) != len(values):
        raise PluginAssetsError(f"{field} repeats an entry")
    return values


def read_plugin_assets(here: Path = HERE) -> tuple[list[str], list[str]]:
    """The one declaration of what this repository ships into a vault.

    It used to be a `plugin/*` wildcard here, an array in
    `scripts/check-install-current.mjs`, and a copy of that array in the test
    suite. A wildcard ships whatever happens to be in the directory, and three
    lists that must agree eventually do not — quietly, and in the direction
    where a file is copied that nothing afterwards checks.
    """
    file = here / "plugin-assets.json"
    try:
        parsed = json.loads(file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise PluginAssetsError(f"plugin-assets.json could not be read: {exc}") from exc
    if not isinstance(parsed, dict):
        raise PluginAssetsError("plugin-assets.json is not an object")
    if set(parsed) != MANIFEST_KEYS:
        raise PluginAssetsError(
            "plugin-assets.json must carry exactly "
            f"{', '.join(sorted(MANIFEST_KEYS))} (got {', '.join(sorted(parsed)) or 'nothing'})"
        )
    # bool is a subclass of int in Python, so `True == 1`.  JSON `true` is not
    # schema version 1 and the Node reader already rejects it.
    if type(parsed["schema_version"]) is not int or parsed["schema_version"] != 1:
        raise PluginAssetsError(
            f"unsupported plugin-assets schema_version {parsed['schema_version']!r}")
    if parsed["type"] != MANIFEST_TYPE:
        raise PluginAssetsError(f"unsupported plugin-assets type {parsed['type']!r}")
    shipped = _check_names(parsed["shipped"], "shipped")
    vault_owned = _check_names(parsed["vault_owned"], "vault_owned")
    overlap = sorted(set(shipped) & set(vault_owned))
    if overlap:
        raise PluginAssetsError(
            f"{', '.join(overlap)} cannot be both shipped and vault-owned")
    return shipped, vault_owned


def shipped_file_problem(path: Path) -> str | None:
    """A shipped source must be a real, present, regular file — never a link."""
    try:
        stat = path.lstat()
    except OSError:
        return "is missing"
    if Path(path).is_symlink():
        return "is a symlink"
    from stat import S_ISDIR, S_ISREG
    if S_ISDIR(stat.st_mode):
        return "is a directory"
    if not S_ISREG(stat.st_mode):
        return "is not a regular file"
    return None


def directory_problem(path: Path, *, missing_ok: bool = False) -> str | None:
    """A managed directory must be a real directory, never an indirection."""
    try:
        stat = path.lstat()
    except FileNotFoundError:
        return None if missing_ok else "is missing"
    except OSError as exc:
        return f"cannot be inspected: {exc}"
    if path.is_symlink():
        return "is a symlink"
    from stat import S_ISDIR
    if not S_ISDIR(stat.st_mode):
        return "is not a directory"
    return None


def optional_regular_file_problem(path: Path) -> str | None:
    """An absent managed file is fine; an existing one must be a real file."""
    if not path.exists() and not path.is_symlink():
        return None
    return shipped_file_problem(path)


def unknown_installed_entries(directory: Path, owned: set[str]) -> list[Path]:
    """Everything in the installed plugin directory the manifest cannot explain.

    Returned, never touched. An installer that deletes what it does not
    recognise is a worse failure than one that stops: the file it removes may
    be the only copy of something, and "unexpected" is not "disposable".
    """
    if not directory.is_dir():
        return []
    return sorted(entry for entry in directory.iterdir() if entry.name not in owned)


def preflight_plugin_directory(vault: Path, *, recover: bool = True,
                               source_dir: Path | None = None, ui_root: Path | None = None) -> None:
    """Refuse the whole install before new configuration is written.

    Order matters here and is the reason this is a separate step: the installer
    merges `app.json`, core-plugin state and community-plugin enablement before
    it copies anything, so a refusal discovered at copy time would already have
    changed the learner's vault settings. A real install may first complete a
    fully recorded rollback left by a killed prior install; a dry run never does.
    """
    ui_root = HERE if ui_root is None else ui_root
    shipped, vault_owned = read_plugin_assets(ui_root)
    source_dir = source_dir if source_dir is not None else ui_root / "plugin"
    source_problem = directory_problem(source_dir)
    if source_problem:
        sys.exit(
            f"install: plugin/ {source_problem}; refusing a build source that is "
            "missing, misshapen, or indirect. Nothing was written."
        )
    broken = [(name, shipped_file_problem(source_dir / name)) for name in shipped]
    broken = [(name, problem) for name, problem in broken if problem]
    if broken:
        sys.exit("install: this checkout cannot ship a complete plugin:\n"
                 + "\n".join(f"  plugin/{name} {problem}" for name, problem in broken)
                 + "\n  Run `npm run build` first; nothing was written.")
    surplus = unknown_installed_entries(source_dir, set(shipped))
    if surplus:
        sys.exit("install: plugin/ holds files the shipping manifest does not declare:\n"
                 + "\n".join(f"  {entry}" for entry in surplus)
                 + "\n  Declare them in plugin-assets.json or remove them; nothing"
                   " undeclared is shipped. Nothing was written.")
    obsidian = vault / ".obsidian"
    plugins = obsidian / "plugins"
    installed = plugins / PLUGIN_ID
    bases = vault / "bases"
    for directory in (obsidian, plugins, installed, bases):
        problem = directory_problem(directory, missing_ok=True)
        if problem:
            sys.exit(
                f"install: {directory} {problem}; managed install directories must "
                "be real directories inside the vault. Nothing was written."
            )
    managed_files = [
        obsidian / "app.json",
        obsidian / "core-plugins.json",
        obsidian / "community-plugins.json",
    ]
    base_source = ui_root / "bases"
    source_problem = directory_problem(base_source)
    if source_problem:
        sys.exit(f"install: {base_source} {source_problem}; nothing was written.")
    base_files = sorted(base_source.glob("*.base"))
    if not base_files:
        sys.exit(f"install: nothing matches {base_source}/*.base; nothing was written.")
    source_file_problems = [
        (path, shipped_file_problem(path)) for path in base_files
    ]
    source_file_problems = [row for row in source_file_problems if row[1]]
    if source_file_problems:
        sys.exit(
            "install: the bases source contains an indirect or misshapen file:\n"
            + "\n".join(f"  {path} {problem}" for path, problem in source_file_problems)
            + "\n  Nothing was written."
        )
    managed_files.extend(bases / path.name for path in base_files)
    managed_problems = [
        (path, optional_regular_file_problem(path)) for path in managed_files
    ]
    managed_problems = [row for row in managed_problems if row[1]]
    if managed_problems:
        sys.exit(
            "install: a managed vault file is indirect or misshapen:\n"
            + "\n".join(f"  {path} {problem}" for path, problem in managed_problems)
            + "\n  Nothing was written."
        )
    unknown = unknown_installed_entries(installed, set(shipped) | set(vault_owned))
    misshapen = [
        (name, shipped_file_problem(installed / name))
        for name in [*shipped, *vault_owned]
        if (installed / name).exists() or (installed / name).is_symlink()
    ]
    misshapen = [(name, problem) for name, problem in misshapen if problem]
    if unknown or misshapen:
        lines = [f"  {entry}" for entry in unknown]
        lines += [f"  {installed / name} {problem} (expected a regular file)"
                  for name, problem in misshapen]
        sys.exit(
            "install: the installed plugin directory holds entries this build does "
            "not own:\n" + "\n".join(lines)
            + "\n  Nothing was written, and nothing was deleted, moved, or quarantined."
            "\n  Review each path yourself, then run the installer again."
        )
    # Recovery is deliberately last. Once it succeeds, no later preflight
    # refusal may claim the vault was untouched when recovery restored bytes or
    # retired transaction evidence.
    journal = plugins / INSTALL_TRANSACTION
    if journal.exists() or journal.is_symlink():
        if not recover:
            raise PluginAssetsError(
                f"an interrupted plugin install is recorded at {journal}; "
                "dry-run will not alter or recover it"
            )
        recover_interrupted_install(plugins, installed, shipped)


def _check_directory_chain(anchor: Path, directory: Path) -> None:
    """Refuse symlinks or non-directories along `anchor -> directory`."""
    if problem := directory_problem(anchor, missing_ok=False):
        sys.exit(f"install: {anchor} {problem}; refusing write")
    try:
        rel = directory.relative_to(anchor)
    except ValueError:
        if problem := directory_problem(directory, missing_ok=True):
            sys.exit(f"install: {directory} {problem}; refusing write")
        return
    current = anchor
    for part in rel.parts:
        current = current / part
        if problem := directory_problem(current, missing_ok=True):
            sys.exit(f"install: {current} {problem}; refusing write")


def _ensure_real_directory(directory: Path, *, anchor: Path | None = None) -> None:
    """Create missing directories under `anchor`, rejecting any symlink component."""
    check_anchor = anchor if anchor is not None else directory.parent
    _check_directory_chain(check_anchor, directory)
    try:
        rel = directory.relative_to(check_anchor)
    except ValueError:
        if not directory.exists():
            directory.mkdir(parents=True, exist_ok=True)
            _sync_directory(directory)
            _sync_directory(directory.parent)
        return
    current = check_anchor
    for part in rel.parts:
        parent = current
        current = current / part
        if not current.exists():
            current.mkdir()
            _sync_directory(current)
            _sync_directory(parent)


def _read_regular_bytes(path: Path) -> bytes:
    """Read a regular file with O_NOFOLLOW so symlinks are never traversed."""
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(path, flags)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode):
            raise OSError(f"{path} is not a regular file")
        with os.fdopen(descriptor, "rb") as handle:
            descriptor = -1
            return handle.read()
    finally:
        if descriptor >= 0:
            os.close(descriptor)


def _atomic_write_bytes(target: Path, data: bytes, *, anchor: Path | None = None,
                        mode: int = 0o644) -> None:
    """Atomically write `data` via an exclusive O_NOFOLLOW temp file and F_FULLFSYNC."""
    _ensure_real_directory(target.parent, anchor=anchor)
    if problem := optional_regular_file_problem(target):
        sys.exit(f"install: {target} {problem}; refusing write")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    tmp: Path | None = None
    descriptor = -1
    for _ in range(32):
        candidate = target.parent / f".{target.name}.{secrets.token_hex(6)}.tmp"
        try:
            descriptor = os.open(candidate, flags, mode)
            tmp = candidate
            break
        except FileExistsError:
            continue
    else:
        raise RuntimeError(f"could not allocate exclusive temp file beside {target}")
    try:
        try:
            view = memoryview(data)
            written = 0
            while written < len(view):
                written += os.write(descriptor, view[written:])
            _sync_fd(descriptor)
        finally:
            os.close(descriptor)
        os.replace(tmp, target)
        tmp = None
        _sync_directory(target.parent)
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def _read_regular_json(vault: Path, target: Path, warning_label: str, *, default):
    _check_directory_chain(vault, target.parent)
    if problem := optional_regular_file_problem(target):
        sys.exit(f"install: {target} {problem}; refusing {warning_label}")
    if not target.exists():
        return default
    try:
        return json.loads(_read_regular_bytes(target).decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        log(f"WARNING: {target} {warning_label}")
        return default


def merge_app_json(vault: Path, dry: bool) -> None:
    src = json.loads((HERE / "vault-config" / "app.json").read_text(encoding="utf-8"))
    src.pop("_comment", None)
    target = vault / ".obsidian" / "app.json"
    current = _read_regular_json(vault, target, "is not valid JSON — replacing it", default={})
    if not isinstance(current, dict):
        log(f"WARNING: {target} is not a JSON object — replacing it")
        current = {}
    merged = {**current, **src}
    # union, not clobber, for the ignore filters
    filters = list(dict.fromkeys(
        (current.get("userIgnoreFilters") or []) + src["userIgnoreFilters"]))
    merged["userIgnoreFilters"] = filters
    log(f"app.json: merge {sorted(src)} into {target}")
    if not dry:
        encoded = (json.dumps(merged, indent=2, sort_keys=True) + "\n").encode("utf-8")
        _atomic_write_bytes(target, encoded, anchor=vault)


def merge_core_plugins(vault: Path, dry: bool) -> None:
    """Merge the managed CORE-plugin states. Only the keys we name are touched;
    every other core plugin keeps whatever Aram set. Rationale per key lives in
    vault-config/core-plugins.json."""
    src = json.loads((HERE / "vault-config" / "core-plugins.json").read_text(encoding="utf-8"))
    managed = {k: v for k, v in src.items() if not k.startswith("_")}
    target = vault / ".obsidian" / "core-plugins.json"
    current = _read_regular_json(vault, target, "is not valid JSON — replacing it", default={})
    if not isinstance(current, dict):
        log(f"WARNING: {target} is not a JSON object — replacing it")
        current = {}
    changed = {k: v for k, v in managed.items() if current.get(k) != v}
    merged = {**current, **managed}
    log(f"core-plugins.json: {len(managed)} managed key(s), "
        f"{len(changed)} changed{': ' + ', '.join(f'{k}={v}' for k, v in changed.items()) if changed else ''}")
    if not dry:
        encoded = (json.dumps(merged, indent=2, sort_keys=True) + "\n").encode("utf-8")
        _atomic_write_bytes(target, encoded, anchor=vault)


def enable_plugins(vault: Path, dry: bool, extra: list[str] | None = None) -> None:
    target = vault / ".obsidian" / "community-plugins.json"
    plugins = _read_regular_json(vault, target, "invalid — rewriting", default=[])
    if not isinstance(plugins, list):
        log(f"WARNING: {target} invalid — rewriting")
        plugins = []
    for plugin_id in [PLUGIN_ID, *(extra or [])]:
        _validate_plugin_id(plugin_id)
        if plugin_id not in plugins:
            plugins.append(plugin_id)
    log(f"community-plugins.json: {plugins}")
    if not dry:
        encoded = (json.dumps(plugins, indent=2) + "\n").encode("utf-8")
        _atomic_write_bytes(target, encoded, anchor=vault)


def copy_tree(src: Path, dst: Path, pattern: str, dry: bool) -> None:
    if problem := directory_problem(src):
        sys.exit(f"install: {src} {problem} — broken checkout")
    files = sorted(src.glob(pattern))
    if not files:
        sys.exit(f"install: nothing matches {src}/{pattern} — broken checkout")
    for f in files:
        if problem := shipped_file_problem(f):
            sys.exit(f"install: {f} {problem}; refusing copy")
    _check_directory_chain(dst.parent, dst)
    for f in files:
        if problem := optional_regular_file_problem(dst / f.name):
            sys.exit(f"install: {dst / f.name} {problem}; refusing copy")
    log(f"copy {len(files)} file(s): {src.name}/{pattern} -> {dst}")
    if not dry:
        for f in files:
            dest_file = dst / f.name
            _atomic_write_bytes(dest_file, _read_regular_bytes(f), anchor=dst.parent)
            shutil.copystat(f, dest_file, follow_symlinks=False)


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _copy_regular_file(source: Path, destination: Path) -> None:
    """Create one staged file without following a destination link."""
    with source.open("rb") as incoming, destination.open("xb") as outgoing:
        shutil.copyfileobj(incoming, outgoing)
        outgoing.flush()
        _sync_fd(outgoing.fileno())
    shutil.copystat(source, destination, follow_symlinks=False)


def _sync_directory(directory: Path) -> None:
    descriptor = os.open(directory, os.O_RDONLY)
    try:
        _sync_fd(descriptor)
    finally:
        os.close(descriptor)


def _write_json_exclusive(path: Path, payload: dict):
    """Create and lock one marker without replacing another installer's.

    The returned handle deliberately remains open for the whole transaction.
    `O_EXCL` chooses one installer; `flock` lets a later preflight distinguish
    that live owner from residue left by a process that was killed.
    """
    encoded = (json.dumps(payload, indent=2, sort_keys=True) + "\n").encode("utf-8")
    flags = os.O_RDWR | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    descriptor = os.open(path, flags, 0o600)
    handle = None
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        handle = os.fdopen(descriptor, "r+b")
        descriptor = -1
        handle.write(encoded)
        handle.flush()
        _sync_fd(handle.fileno())
        return handle
    except Exception:
        if handle is not None:
            handle.close()
        if descriptor >= 0:
            os.close(descriptor)
        path.unlink(missing_ok=True)
        raise


def _write_json_durable(path: Path, payload: dict) -> None:
    encoded = (json.dumps(payload, indent=2, sort_keys=True) + "\n").encode("utf-8")
    with path.open("xb") as handle:
        handle.write(encoded)
        handle.flush()
        _sync_fd(handle.fileno())


def _hash_or_missing(path: Path) -> str | None:
    if not path.exists() and not path.is_symlink():
        return None
    problem = shipped_file_problem(path)
    if problem:
        raise PluginAssetsError(f"{path} {problem}; refusing transaction recovery")
    return _sha256(path)


def _transaction_payload(
    workspace: str,
    shipped: list[str],
    old_hashes: dict[str, str | None],
    new_hashes: dict[str, str],
) -> dict:
    return {
        "schema_version": 1,
        "type": INSTALL_TRANSACTION_TYPE,
        "plugin_id": PLUGIN_ID,
        "workspace": workspace,
        "shipped": shipped,
        "old_sha256": old_hashes,
        "new_sha256": new_hashes,
    }


def _plan_payload(
    shipped: list[str],
    old_hashes: dict[str, str | None],
    new_hashes: dict[str, str],
) -> dict:
    return {
        "schema_version": 1,
        "type": INSTALL_PLAN_TYPE,
        "shipped": shipped,
        "old_sha256": old_hashes,
        "new_sha256": new_hashes,
    }


def _valid_sha256(value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def _validate_hash_map(
    value: object,
    shipped: list[str],
    *,
    missing_allowed: bool,
    label: str,
) -> dict[str, str | None]:
    if not isinstance(value, dict) or set(value) != set(shipped):
        raise PluginAssetsError(f"interrupted transaction has an invalid {label} map")
    for name in shipped:
        digest = value[name]
        if not (_valid_sha256(digest) or (missing_allowed and digest is None)):
            raise PluginAssetsError(
                f"interrupted transaction has an invalid {label} digest for {name}"
            )
    return value


def _read_transaction(handle, shipped: list[str]) -> dict:
    try:
        handle.seek(0)
        payload = json.load(handle)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise IncompleteTransactionMarker(
            f"interrupted transaction marker is unreadable: {exc}"
        ) from exc
    expected = {
        "schema_version", "type", "plugin_id", "workspace", "shipped",
        "old_sha256", "new_sha256",
    }
    if not isinstance(payload, dict) or set(payload) != expected:
        raise PluginAssetsError("interrupted transaction marker has an invalid shape")
    if (type(payload["schema_version"]) is not int
            or payload["schema_version"] != 1
            or payload["type"] != INSTALL_TRANSACTION_TYPE
            or payload["plugin_id"] != PLUGIN_ID
            or payload["shipped"] != shipped):
        raise PluginAssetsError("interrupted transaction marker does not match this installer")
    workspace = payload["workspace"]
    if (not isinstance(workspace, str)
            or re.fullmatch(
                re.escape(INSTALL_WORKSPACE_PREFIX) + r"[0-9a-f]{24}", workspace,
            ) is None):
        raise PluginAssetsError("interrupted transaction names an unsafe workspace")
    _validate_hash_map(
        payload["old_sha256"], shipped, missing_allowed=True, label="old_sha256",
    )
    _validate_hash_map(
        payload["new_sha256"], shipped, missing_allowed=False, label="new_sha256",
    )
    return payload


def _read_plan(path: Path, transaction: dict, shipped: list[str]) -> None:
    problem = shipped_file_problem(path)
    if problem:
        raise PluginAssetsError(f"interrupted transaction {path} {problem}")
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise PluginAssetsError(f"interrupted transaction plan is unreadable: {exc}") from exc
    expected = {"schema_version", "type", "shipped", "old_sha256", "new_sha256"}
    if not isinstance(payload, dict) or set(payload) != expected:
        raise PluginAssetsError("interrupted transaction plan has an invalid shape")
    if (type(payload["schema_version"]) is not int
            or payload["schema_version"] != 1
            or payload["type"] != INSTALL_PLAN_TYPE
            or payload["shipped"] != shipped
            or payload["old_sha256"] != transaction["old_sha256"]
            or payload["new_sha256"] != transaction["new_sha256"]):
        raise PluginAssetsError("interrupted transaction plan does not match its marker")


def _validate_transaction_workspace(workspace: Path, shipped: list[str]) -> None:
    """Prove every recursively removed entry belongs to this transaction."""
    if not workspace.exists() and not workspace.is_symlink():
        return
    problem = directory_problem(workspace)
    if problem:
        raise PluginAssetsError(f"transaction workspace {workspace} {problem}")
    allowed_top = {"staged", "backups", INSTALL_PLAN}
    unexpected_top = [entry for entry in workspace.iterdir() if entry.name not in allowed_top]
    if unexpected_top:
        raise PluginAssetsError(
            "transaction workspace contains unowned entries: "
            + ", ".join(str(entry) for entry in sorted(unexpected_top))
        )
    for directory_name in ("staged", "backups"):
        directory = workspace / directory_name
        if not directory.exists() and not directory.is_symlink():
            continue
        directory_issue = directory_problem(directory)
        if directory_issue:
            raise PluginAssetsError(
                f"transaction workspace {directory} {directory_issue}"
            )
        unexpected = [entry for entry in directory.iterdir() if entry.name not in shipped]
        misshapen = [
            (entry, shipped_file_problem(entry))
            for entry in directory.iterdir() if entry.name in shipped
        ]
        misshapen = [(entry, issue) for entry, issue in misshapen if issue]
        if unexpected or misshapen:
            details = [str(entry) for entry in sorted(unexpected)]
            details.extend(f"{entry} {issue}" for entry, issue in misshapen)
            raise PluginAssetsError(
                "transaction workspace contains unowned or misshapen entries: "
                + ", ".join(details)
            )
    plan = workspace / INSTALL_PLAN
    if plan.exists() or plan.is_symlink():
        plan_issue = shipped_file_problem(plan)
        if plan_issue:
            raise PluginAssetsError(f"transaction workspace {plan} {plan_issue}")


def _finish_install_transaction(
    journal: Path,
    workspace: Path,
    parent: Path,
    shipped: list[str],
) -> None:
    """Remove recoverable evidence only after the live set is fully old or new."""
    _validate_transaction_workspace(workspace, shipped)
    if workspace.exists() or workspace.is_symlink():
        shutil.rmtree(workspace)
        _sync_directory(parent)
    journal.unlink()
    _sync_directory(parent)


def _prepare_install_workspace(workspace: Path) -> tuple[Path, Path]:
    workspace.mkdir(mode=0o700)
    staged = workspace / "staged"
    backups = workspace / "backups"
    staged.mkdir()
    backups.mkdir()
    return staged, backups


def recover_interrupted_install(parent: Path, dst: Path, shipped: list[str]) -> None:
    """Validate and deterministically finish or roll back a killed promotion."""
    journal = parent / INSTALL_TRANSACTION
    problem = shipped_file_problem(journal)
    if problem:
        raise PluginAssetsError(f"interrupted transaction marker {journal} {problem}")
    flags = os.O_RDWR | getattr(os, "O_NONBLOCK", 0)
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    descriptor = os.open(journal, flags)
    try:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise PluginAssetsError(
                f"interrupted transaction marker {journal} is not a regular file"
            )
        handle = os.fdopen(descriptor, "r+b")
        descriptor = -1
    finally:
        if descriptor >= 0:
            os.close(descriptor)
    try:
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise PluginAssetsError(
                f"another plugin install still owns {journal}; refusing concurrent recovery"
            ) from exc
        try:
            transaction = _read_transaction(handle, shipped)
        except IncompleteTransactionMarker:
            # The fixed marker is published before any workspace or live-file
            # operation. If its owner died during that first write, no valid
            # transaction workspace can exist and removing the incomplete
            # reserved marker is safe. A workspace means the invariant cannot
            # be proven, so preserve everything for review.
            workspace_pattern = re.compile(
                re.escape(INSTALL_WORKSPACE_PREFIX) + r"[0-9a-f]{24}"
            )
            workspaces = [
                entry for entry in parent.iterdir()
                if workspace_pattern.fullmatch(entry.name)
            ]
            if workspaces:
                raise
            try:
                journal.unlink()
                _sync_directory(parent)
            except OSError as exc:
                raise PluginRecoveryError(
                    f"incomplete transaction marker cleanup failed at {journal}: {exc}"
                ) from exc
            log("recovered interrupted plugin install: removed incomplete marker ✓")
            return
        workspace = parent / transaction["workspace"]
        _validate_transaction_workspace(workspace, shipped)
        old_hashes = transaction["old_sha256"]
        new_hashes = transaction["new_sha256"]
        current_hashes = {name: _hash_or_missing(dst / name) for name in shipped}
        unknown = [
            name for name in shipped
            if current_hashes[name] not in {old_hashes[name], new_hashes[name]}
        ]
        if unknown:
            raise PluginAssetsError(
                "interrupted transaction cannot account for the current bytes of "
                + ", ".join(unknown)
            )
        all_old = all(current_hashes[name] == old_hashes[name] for name in shipped)
        all_new = all(current_hashes[name] == new_hashes[name] for name in shipped)
        plan = workspace / INSTALL_PLAN

        if all_old or all_new:
            try:
                _finish_install_transaction(journal, workspace, parent, shipped)
            except OSError as exc:
                raise PluginRecoveryError(
                    "live plugin assets are complete, but interrupted transaction "
                    f"cleanup failed; inspect {journal}: {exc}"
                ) from exc
            state = "previous" if all_old and not all_new else "promoted"
            log(f"recovered interrupted plugin install: verified {state} asset set ✓")
            return
        if not plan.exists() and not plan.is_symlink():
            raise PluginAssetsError(
                "interrupted transaction is mixed but has no verified rollback plan"
            )
        _read_plan(plan, transaction, shipped)

        backups = workspace / "backups"
        backups_problem = directory_problem(backups)
        if backups_problem:
            raise PluginAssetsError(
                f"interrupted transaction backups {backups} {backups_problem}"
            )
        # Validate every backup before changing the first live file. A corrupt
        # later backup must not turn a recoverable mixed set into a different
        # partially restored set.
        actions: list[tuple[str, Path | None]] = []
        for name in reversed(shipped):
            if current_hashes[name] == old_hashes[name]:
                continue
            if old_hashes[name] is None:
                actions.append((name, None))
                continue
            backup = backups / name
            backup_problem = shipped_file_problem(backup)
            if backup_problem or _sha256(backup) != old_hashes[name]:
                raise PluginAssetsError(
                    f"backup is not the recorded previous {name}; no recovery file changed"
                )
            actions.append((name, backup))

        rollback_failures: list[str] = []
        changed: list[str] = []
        for name, backup in actions:
            try:
                if backup is None:
                    (dst / name).unlink()
                else:
                    os.replace(backup, dst / name)
                changed.append(name)
            except OSError:
                rollback_failures.append(name)
                break
        try:
            _sync_directory(dst)
        except OSError:
            rollback_failures.append("plugin directory durability")
        try:
            restored = {name: _hash_or_missing(dst / name) for name in shipped}
            rollback_failures.extend(
                name for name in shipped
                if restored[name] != old_hashes[name] and name not in rollback_failures
            )
        except PluginAssetsError:
            rollback_failures.append("live plugin shape")
        if rollback_failures:
            error_type = PluginRecoveryError if changed else PluginAssetsError
            changed_detail = (
                f"; restored {', '.join(changed)} before the failure"
                if changed else "; no recovery file changed"
            )
            raise error_type(
                "interrupted transaction rollback is incomplete for "
                + ", ".join(sorted(set(rollback_failures)))
                + changed_detail
                + f"; evidence retained at {journal}"
            )
        try:
            _finish_install_transaction(journal, workspace, parent, shipped)
        except (OSError, PluginAssetsError) as exc:
            raise PluginRecoveryError(
                "the previous plugin asset set was restored, but transaction "
                f"cleanup failed; evidence remains at {journal}: {exc}"
            ) from exc
        log("recovered interrupted plugin install: previous asset set restored ✓")
    finally:
        handle.close()


def copy_shipped_plugin(dst: Path, shipped: list[str], dry: bool, *,
                        source_dir: Path | None = None,
                        expected_hashes: dict[str, str] | None = None,
                        expected_old_hashes: dict[str, str | None] | None = None) -> None:
    """Stage and verify the complete build before promoting any live asset.

    Promotion replaces names rather than writing through them, keeps
    vault-owned `data.json` in place, and rolls ordinary failures back to the
    byte-for-byte previous set.  A durable marker is written before the first
    promotion; if the process is killed, both this installer and the status
    checker refuse to call the mixed state current. The next installer verifies
    the recorded hashes and either accepts the complete new set or rolls a
    mixed set back to the complete previous one.
    """
    source_dir = source_dir if source_dir is not None else HERE / "plugin"
    source_hashes = None
    if expected_hashes is not None:
        source_hashes = {name: _sha256(source_dir / name) for name in shipped}
        if source_hashes != expected_hashes:
            raise PluginAssetsError("artifact source differs from its verified receipt")
    log(f"copy {len(shipped)} declared file(s): {source_dir} -> {dst}")
    if dry:
        return
    dst.mkdir(parents=True, exist_ok=True)
    parent = dst.parent
    journal = parent / INSTALL_TRANSACTION
    source_hashes = source_hashes or {name: _sha256(source_dir / name) for name in shipped}
    old_hashes = {name: _hash_or_missing(dst / name) for name in shipped}
    if expected_old_hashes is not None and old_hashes != expected_old_hashes:
        raise PluginAssetsError("installed before-state changed after acceptance preflight")
    workspace = parent / f"{INSTALL_WORKSPACE_PREFIX}{secrets.token_hex(12)}"
    journal_payload = _transaction_payload(
        workspace.name, shipped, old_hashes, source_hashes,
    )
    try:
        journal_handle = _write_json_exclusive(journal, journal_payload)
    except FileExistsError as exc:
        raise PluginAssetsError(
            f"another plugin install owns {journal}; refusing concurrent promotion"
        ) from exc
    except OSError as exc:
        raise PluginAssetsError(
            f"cannot create durable plugin transaction marker {journal}: {exc}"
        ) from exc
    promoted: list[str] = []
    try:
        try:
            _sync_directory(parent)
            staged, backups = _prepare_install_workspace(workspace)
            # The plan and backups are useless after a machine crash if the
            # workspace directory entry itself was never persisted.
            _sync_directory(parent)
            for name in shipped:
                source = source_dir / name
                target = staged / name
                _copy_regular_file(source, target)
                if _sha256(target) != source_hashes[name]:
                    raise PluginAssetsError(f"staged {name} does not match its source")
            for name in shipped:
                current = dst / name
                if _hash_or_missing(current) != old_hashes[name]:
                    raise PluginAssetsError(
                        f"installed {name} changed while the transaction was being staged"
                    )
                if old_hashes[name] is not None:
                    _copy_regular_file(current, backups / name)
                    if _sha256(backups / name) != old_hashes[name]:
                        raise PluginAssetsError(f"backup of {name} is not byte-identical")

            _sync_directory(staged)
            _sync_directory(backups)
            _write_json_durable(
                workspace / INSTALL_PLAN,
                _plan_payload(shipped, old_hashes, source_hashes),
            )
            _sync_directory(workspace)

            # Keep build-info last: Diagnostics must never describe the new build
            # while an older runtime asset is still being promoted.
            order = [name for name in shipped if name != "build-info.json"]
            if "build-info.json" in shipped:
                order.append("build-info.json")
            for name in order:
                os.replace(staged / name, dst / name)
                promoted.append(name)
            _sync_directory(dst)
            mismatched = [
                name for name in shipped
                if _hash_or_missing(dst / name) != source_hashes[name]
            ]
            if mismatched:
                raise PluginAssetsError(
                    f"promoted files do not match their source: {', '.join(mismatched)}"
                )
        except Exception as exc:
            rollback_failures: list[str] = []
            for name in reversed(promoted):
                try:
                    if old_hashes[name] is not None:
                        os.replace(backups / name, dst / name)
                    else:
                        (dst / name).unlink(missing_ok=True)
                except OSError:
                    rollback_failures.append(name)
            if not rollback_failures:
                try:
                    _sync_directory(dst)
                except OSError:
                    rollback_failures.append("plugin directory durability")
            if not rollback_failures:
                try:
                    _finish_install_transaction(journal, workspace, parent, shipped)
                except (OSError, PluginAssetsError):
                    rollback_failures.append("transaction cleanup")
            suffix = (
                f"; rollback incomplete for {', '.join(sorted(rollback_failures))}; "
                f"transaction retained at {journal}"
                if rollback_failures else "; the previous plugin build was restored"
            )
            raise PluginAssetsError(f"plugin promotion failed: {exc}{suffix}") from exc
        try:
            _finish_install_transaction(journal, workspace, parent, shipped)
        except (OSError, PluginAssetsError) as exc:
            raise PluginAssetsError(
                "plugin assets were promoted and verified, but transaction cleanup "
                f"is incomplete; the next install will recover {journal}: {exc}"
            ) from exc
        log(
            f"verified and transactionally promoted {len(shipped)} "
            "shipped file(s) by sha256 ✓"
        )
    finally:
        journal_handle.close()


def verify_gitignore(vault: Path) -> None:
    gi = vault / ".gitignore"
    text = gi.read_text(encoding="utf-8") if gi.is_file() else ""
    missing = [p for p in (".obsidian/", "/bases/", "/.trash/") if p not in text]
    if missing:
        log(f"WARNING: core .gitignore lacks {missing} — add them CORE-side "
            "(the installer never edits tracked core files)")
    else:
        log(".gitignore covers .obsidian/, /bases/, /.trash/ ✓")


def node_candidates() -> list[Path]:
    """Where a Node binary plausibly lives on this machine, best first.

    A GUI-launched or bare shell often has none of these on PATH, so refusing
    the install because `which node` came back empty is a false negative. The
    installer looks in the usual places itself rather than making the caller
    paste an absolute path (which is how a cache directory ended up hardcoded
    in the README).
    """
    found: list[Path] = []
    which = shutil.which("node")
    if which:
        found.append(Path(which))
    found += [Path("/opt/homebrew/bin/node"),          # Homebrew, Apple silicon
              Path("/usr/local/bin/node"),             # Homebrew, Intel / manual
              Path("/usr/bin/node")]                   # system / Linux
    # nvm and Volta keep versioned trees; take the highest version present.
    for root, glob in ((Path.home() / ".nvm" / "versions" / "node", "*/bin/node"),
                       (Path.home() / ".volta" / "tools" / "image" / "node", "*/bin/node")):
        if root.is_dir():
            found += sorted(root.glob(glob), reverse=True)
    # Bundled agent runtimes (the path this project's README used to hardcode).
    runtimes = Path.home() / ".cache" / "codex-runtimes"
    if runtimes.is_dir():
        found += sorted(runtimes.glob("*/dependencies/node/bin/node"), reverse=True)
    return found


def _git_rev_parse(repo: Path) -> str | None:
    """40-character HEAD revision, or ``None`` if it cannot be established.

    ``None`` is never read downstream as "clean" or as matching anything —
    every caller treats an unreadable Git state as install-blocking, the same
    way a nonzero or timed-out status is treated elsewhere in this release
    (tools/codex_obsidian.py's GitStatusError is the Core-side counterpart).
    """
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=repo,
            capture_output=True, text=True, timeout=30, env=_clean_git_env(),
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if proc.returncode != 0:
        return None
    value = proc.stdout.strip()
    return value if re.fullmatch(r"[0-9a-f]{40}", value) else None


def real_vault_install_problems(vault: Path, build_info: dict, *, ui_root: Path | None = None) -> list[str]:
    """Every reason a real-vault install must refuse; empty means clear.

    Unknown is never clean: a missing, malformed, or unreadable value is
    exactly as blocking here as a definite dirty flag or a definite mismatch.
    """
    problems: list[str] = []

    def revision_ok(value: object) -> bool:
        return isinstance(value, str) and bool(re.fullmatch(r"[0-9a-f]{40}", value))

    ui_revision = build_info.get("source_revision")
    if not revision_ok(ui_revision):
        problems.append(
            f"build-info.json source_revision is not a readable 40-character "
            f"revision: {ui_revision!r}"
        )
    if build_info.get("source_dirty") is not False:
        problems.append(
            "the UI worktree is dirty or its state is unknown "
            f"(source_dirty={build_info.get('source_dirty')!r})"
        )

    core_revision = build_info.get("core_revision")
    if not revision_ok(core_revision):
        problems.append(
            f"build-info.json core_revision is not a readable 40-character "
            f"revision: {core_revision!r}"
        )
    if build_info.get("core_dirty") is not False:
        problems.append(
            "the Core worktree is dirty or its state is unknown "
            f"(core_dirty={build_info.get('core_dirty')!r})"
        )

    actual_ui = _git_rev_parse(HERE if ui_root is None else ui_root)
    if actual_ui is None:
        problems.append("cannot read the UI repository's current Git revision")
    elif revision_ok(ui_revision) and actual_ui != ui_revision:
        problems.append(
            f"build-info.json source_revision ({ui_revision}) does not match "
            f"the current UI HEAD ({actual_ui})"
        )

    actual_core = _git_rev_parse(vault)
    if actual_core is None:
        problems.append("cannot read the Core repository's current Git revision")
    elif revision_ok(core_revision) and actual_core != core_revision:
        problems.append(
            f"build-info.json core_revision ({core_revision}) does not match "
            f"the current Core HEAD ({actual_core})"
        )

    return problems


def resolve_node(explicit: str | None) -> str:
    if explicit:
        if not Path(explicit).is_file():
            sys.exit(f"install: --node {explicit} is not a file")
        return explicit
    for candidate in node_candidates():
        if candidate.is_file():
            return str(candidate)
    sys.exit("install: Node not found — refusing an untested install.\n"
             "  Looked in: PATH, /opt/homebrew/bin, /usr/local/bin, /usr/bin, "
             "~/.nvm, ~/.volta, ~/.cache/codex-runtimes.\n"
             "  Pass --node /absolute/path/to/node, or explicitly use --skip-tests.")


def run_ui_tests(node: str | None = None) -> None:
    """Hard rule 8: runtime fixture tests run before installation."""
    suites = [
        HERE / "tests" / "test-dashboard.js",
        HERE / "tests" / "test-ai-actions.js",
    ]
    missing = [suite.name for suite in suites if not suite.is_file()]
    if missing:
        sys.exit(
            f"install: missing required UI suite(s) {missing} — nothing was written.\n"
            "  Restore the test files, or explicitly use --skip-tests."
        )
    node_bin = resolve_node(node)
    log(f"node: {node_bin}")
    build = subprocess.run([node_bin, str(HERE / "build.mjs")], cwd=HERE,
                           capture_output=True, text=True, timeout=120)
    if build.returncode != 0:
        print(build.stdout)
        print(build.stderr, file=sys.stderr)
        sys.exit("install: UI build FAILED — nothing was written")
    passed = 0
    for suite in suites:
        proc = subprocess.run([node_bin, str(suite)], cwd=HERE,
                              capture_output=True, text=True, timeout=120)
        if proc.returncode != 0:
            print(proc.stdout)
            print(proc.stderr, file=sys.stderr)
            sys.exit(f"install: {suite.name} FAILED — nothing was written (hard rule 8)")
        passed += proc.stdout.count("  ok   ")
    log(f"UI build + tests ✓  ({passed} checks, fixture vault, {len(suites)} suites)")


def merge_plugin_settings(vault: Path, plugin_id: str, config_name: str,
                          dry: bool, extra: dict | None = None) -> None:
    """Merge only LearningOS-managed keys into a community plugin's data.

    A plugin upgrade or reinstall must never erase unrelated user preferences.
    """
    _validate_plugin_id(plugin_id)
    src = json.loads((HERE / "vault-config" / config_name).read_text(encoding="utf-8"))
    src.pop("_comment", None)
    if extra:
        src.update(extra)
    target = vault / ".obsidian" / "plugins" / plugin_id / "data.json"
    current = _read_regular_json(vault, target, "invalid — replacing plugin settings", default={})
    if not isinstance(current, dict):
        log(f"WARNING: {target} not a JSON object — replacing plugin settings")
        current = {}
    merged = {**current, **src}
    changed = [key for key, value in src.items() if current.get(key) != value]
    log(f"ecosystem config: {plugin_id}: {len(src)} managed key(s), "
        f"{len(changed)} changed{': ' + ', '.join(changed) if changed else ''}")
    if not dry:
        encoded = (json.dumps(merged, indent=2, sort_keys=True) + "\n").encode("utf-8")
        _atomic_write_bytes(target, encoded, anchor=vault)


def install_ecosystem(vault: Path, dry: bool) -> list[str]:
    """Install pinned, checksum-verified plugins that serve the learning flow."""
    spec = json.loads((HERE / "ecosystem-plugins.json").read_text(encoding="utf-8"))
    installed: list[str] = []
    for plugin in spec["plugins"]:
        plugin_id = _validate_plugin_id(plugin["id"])
        dest = vault / ".obsidian" / "plugins" / plugin_id
        _check_directory_chain(vault, dest)
        log(f"ecosystem: {plugin['name']} {plugin['version']} ({plugin['purpose']})")
        for filename, meta in plugin["files"].items():
            _validate_filename(filename)
            if not isinstance(meta.get("url"), str) or not meta["url"].startswith("https://"):
                sys.exit(f"install: ecosystem URL must use https for {plugin_id}/{filename}")
            if problem := optional_regular_file_problem(dest / filename):
                sys.exit(f"install: {dest / filename} {problem}; refusing ecosystem install")
        if problem := optional_regular_file_problem(dest / "data.json"):
            sys.exit(f"install: {dest / 'data.json'} {problem}; refusing ecosystem install")
        installed.append(plugin_id)
        if dry:
            continue
        _ensure_real_directory(dest, anchor=vault)
        for filename, meta in plugin["files"].items():
            existing = dest / filename
            if existing.exists() and hashlib.sha256(_read_regular_bytes(existing)).hexdigest() \
                    == meta["sha256"]:
                continue
            request = urllib.request.Request(
                meta["url"], headers={"User-Agent": "LearningOS-Obsidian-installer/1"})
            with urllib.request.urlopen(request, timeout=90) as response:
                content = response.read()
            actual = hashlib.sha256(content).hexdigest()
            if actual != meta["sha256"]:
                sys.exit(f"install: checksum mismatch for {plugin_id}/{filename}: "
                         f"expected {meta['sha256']}, got {actual}")
            _atomic_write_bytes(existing, content, anchor=vault)
    wrapper = vault / "tools" / "codex_obsidian.py"
    if not dry and not wrapper.is_file():
        sys.exit(f"install: Agentic Copilot needs {wrapper}")
    merge_plugin_settings(vault, "agentic-copilot", "agentic-copilot.json", dry,
                          {"customBinaryPath": str(wrapper)})
    merge_plugin_settings(vault, "omnisearch", "omnisearch.json", dry)
    merge_plugin_settings(vault, "text-extractor", "text-extractor.json", dry)
    merge_plugin_settings(vault, "pdf-plus", "pdf-plus.json", dry)
    return installed


def smoke_test_cli(vault: Path) -> None:
    los = vault / "tools" / "los.py"
    if not los.is_file():
        log("NOTE: tools/los.py not found (fixture vault?) — skipping CLI smoke test")
        return
    venv = vault / ".venv" / "bin" / "python"
    python = str(venv) if venv.is_file() else sys.executable
    proc = subprocess.run([python, str(los), "status"], cwd=vault,
                          capture_output=True, text=True, timeout=180,
                          env=_clean_git_env())
    if proc.returncode == 0:
        log("CLI smoke test ✓  (los.py status)")
    else:
        log("WARNING: `los.py status` failed — the plugin's rebuild/validate/"
            "status buttons need Python deps. Fix on the Mac with:\n"
            f"  cd {vault} && make setup\n{proc.stderr.strip()[:300]}")


def _hosted_run(repository: str, run_id: str, expected_sha: str | None,
                workflow_path: str | None = None, *, allow_pending: bool = False) -> dict:
    if not re.fullmatch(r"[1-9][0-9]*", str(run_id)):
        raise PluginAssetsError("hosted run id must be a positive decimal id")
    result = subprocess.run(
        ["gh", "run", "view", str(run_id), "--repo", repository, "--json",
         "databaseId,status,conclusion,headSha,event,attempt,jobs"],
        capture_output=True, text=True, timeout=60,
    )
    try:
        data = json.loads(result.stdout)
        pending = (allow_pending and data["status"] == "in_progress" and not data["conclusion"]
                   and all(job["conclusion"] in ("", None, "success") for job in data["jobs"]))
        successful = (data["status"] == "completed" and data["conclusion"] == "success"
                      and all(job["conclusion"] == "success" for job in data["jobs"]))
        if (result.returncode != 0 or not data["jobs"] or not (successful or pending)
                or (expected_sha is not None and data["headSha"] != expected_sha)):
            raise ValueError("incomplete, failed, skipped or different source")
    except (ValueError, KeyError, TypeError) as exc:
        raise PluginAssetsError(f"hosted acceptance could not be corroborated: {repository}/{run_id}") from exc
    if workflow_path is not None:
        metadata = subprocess.run(["gh", "api", f"repos/{repository}/actions/runs/{run_id}"],
                                  capture_output=True, text=True, timeout=60)
        try:
            if metadata.returncode != 0 or json.loads(metadata.stdout)["path"].split("@")[0] != workflow_path:
                raise ValueError("different workflow")
        except (ValueError, KeyError, TypeError) as exc:
            raise PluginAssetsError("hosted run does not belong to the required workflow") from exc
    return data


def _grouped_pair_proof(job: dict, receipt: dict, rows: list[str]) -> dict[str, list[str]]:
    """gh can label the entire job UNKNOWN STEP when the archive has no per-step files.

    Recover only the two pinned checkout groups and the receipt verification command.
    Require the named hosted steps, their time windows and the exact action inputs.
    The caller still checks each git result and the complete verification object.
    """
    checkout = "##[group]Run actions/checkout@11d5960a326750d5838078e36cf38b85af677262"
    verify = "##[group]Run .venv/bin/python tools/release_pair_receipt.py verify " + chr(92)
    expected = [
        (checkout, "Check out Core at the exact SHA", "Aram164/LearningOS", "repository", receipt["core_sha"]),
        (checkout, "Check out UI at the exact SHA", "Aram164/learningos-obsidian-ui", "obsidian-ui", receipt["ui_sha"]),
    ]
    if job["name"] == "gate":
        expected.append((verify, "Verify the assembled artifact against its own receipt", "", "", ""))
    groups: list[list[tuple[str, str]]] = []
    for row in rows:
        stamp, _, line = row.partition(" ")
        if line.startswith("##[group]Run "):
            groups.append([])
        if groups:
            groups[-1].append((stamp, line))
    selected = [group for group in groups if group[0][1].startswith((
        "##[group]Run actions/checkout@", "##[group]Run .venv/bin/python tools/release_pair_receipt.py verify",
    ))]
    if len(selected) != len(expected):
        raise PluginAssetsError("hosted checkout or receipt group missing or ambiguous")
    proof = {}
    for group, (command, name, repo, path, sha) in zip(selected, expected):
        steps = [s for s in job["steps"] if s["name"] == name]
        if len(steps) != 1 or group[0][1] != command:
            raise PluginAssetsError("hosted checkout or receipt step mismatch")
        start, end = steps[0].get("startedAt"), steps[0].get("completedAt")
        if not start or not end or any(
            not re.fullmatch(r"[0-9-]{10}T[0-9:]{8}(?:[.][0-9]+)?Z", stamp)
            or not start <= stamp[:19] + "Z" <= end for stamp, _ in group
        ):
            raise PluginAssetsError("hosted checkout or receipt outside the named step")
        lines = [line for _, line in group]
        if repo:
            for field, value in (("  repository: ", repo), ("  path: ", path), ("  ref: ", sha),
                                 ("Syncing repository: ", repo)):
                if [line for line in lines if line.startswith(field)] != [field + value]:
                    raise PluginAssetsError("hosted checkout inputs do not match the receipt")
        proof[name] = lines
    return proof


def _pair_job_proof(run: dict, receipt: dict, job_name: str,
                    required_steps: set[str], extra_steps: set[str]) -> dict[str, list[str]]:
    jobs = [job for job in run["jobs"] if job.get("name") == job_name]
    checkout_steps = {
        "Check out Core at the exact SHA": receipt["core_sha"],
        "Check out UI at the exact SHA": receipt["ui_sha"],
    }
    if (len(jobs) != 1 or not {*checkout_steps, *required_steps} <= {
            step["name"] for step in jobs[0].get("steps", []) if step.get("conclusion") == "success"
    }):
        raise PluginAssetsError(f"hosted release-pair {job_name} steps do not match the receipt")
    logs = subprocess.run(
        ["gh", "run", "view", receipt["workflow_run_id"], "--repo", "Aram164/LearningOS",
         "--job", str(jobs[0]["databaseId"]), "--log"],
        capture_output=True, text=True, timeout=60,
    )
    if logs.returncode != 0:
        raise PluginAssetsError(f"hosted release-pair {job_name} logs could not be read")
    proof: dict[str, list[str]] = {}
    selected = {*checkout_steps, *extra_steps}
    unlabelled = []
    for line in logs.stdout.splitlines():
        # gh identifies the workflow job and step before the timestamp.
        fields = line.split("\t", 2)
        if len(fields) == 3 and fields[0] == job_name and fields[1] in selected:
            proof.setdefault(fields[1], []).append(fields[2].partition(" ")[2])
        if len(fields) == 3 and fields[:2] == [job_name, "UNKNOWN STEP"]:
            unlabelled.append(fields[2])
    if unlabelled and len(unlabelled) == len(logs.stdout.splitlines()):
        proof = _grouped_pair_proof(jobs[0], receipt, unlabelled)
    for step, expected in checkout_steps.items():
        lines = proof.get(step, [])
        observed = [result for command, result in zip(lines, lines[1:])
                    if command == "[command]/usr/bin/git log -1 --format=%H"]
        if observed != [expected]:
            raise PluginAssetsError(f"hosted release-pair {job_name} checkout does not match the receipt")
    return proof


def corroborate_release_pair(receipt: dict, *, require_ui_check: bool = False) -> None:
    """Bind the hosted dispatch attempt to the exact checkouts tested by its gate."""
    repo = "Aram164/LearningOS"
    run_id = receipt["workflow_run_id"]
    # A dispatch records the workflow ref in headSha. The gate checks out its
    # Core and UI inputs independently, then rebuilds and verifies their receipt.
    run = _hosted_run(repo, run_id, None, ".github/workflows/release-pair.yml")
    if (str(run.get("databaseId")) != str(run_id) or run.get("event") != "workflow_dispatch"
            or str(run.get("attempt")) != receipt["workflow_run_attempt"]):
        raise PluginAssetsError("hosted release-pair attempt does not match the receipt")
    receipt_step = "Verify the assembled artifact against its own receipt"
    proof = _pair_job_proof(run, receipt, "gate", {
        "Prove the shards are exactly the suite, then run static gates", "Generate the pair receipt",
        receipt_step, "Upload learningos-pair-<core-12>-<ui-12>",
    }, {receipt_step})
    verified = [json.loads(line) for line in proof.get(receipt_step, []) if line.startswith("{")]
    if verified != [{"ok": True, "action": "verify",
                     "core_sha": receipt["core_sha"], "ui_sha": receipt["ui_sha"]}]:
        raise PluginAssetsError("hosted release-pair receipt verification does not match the selected pair")
    if require_ui_check:
        _pair_job_proof(run, receipt, "ui-check", {
            "Verify each checkout is exactly the requested commit and clean",
            "UI check (npm run check)", "Rendered layout witness (headless Chrome)",
        }, set())


def corroborate_hosted_pair(receipt: dict, validate_run: str, ui_run: str, *,
                            allow_pending_ui: bool = False) -> None:
    """A receipt authenticates bytes internally; actual hosted runs prove execution."""
    _hosted_run("Aram164/LearningOS", validate_run, receipt["core_sha"], ".github/workflows/validate.yml")
    ui = _hosted_run("Aram164/learningos-obsidian-ui", ui_run, receipt["ui_sha"],
                     ".github/workflows/ui-ci.yml", allow_pending=allow_pending_ui)
    if allow_pending_ui and ui["status"] == "in_progress":
        corroborate_release_pair(receipt, require_ui_check=True)
        log(f"standalone UI CI {ui_run} is in progress; verified exact-pair UI and rendered checks")
        return
    corroborate_release_pair(receipt)
    if len(ui["jobs"]) != 1:
        raise PluginAssetsError("UI hosted producer proof has an unexpected job population")
    result = subprocess.run(
        ["gh", "api", f"repos/Aram164/learningos-obsidian-ui/actions/jobs/{ui['jobs'][0]['databaseId']}/logs"],
        capture_output=True, text=True, timeout=60,
    )
    observed = set(re.findall(r"Core commit checked out: ([0-9a-f]{40})", result.stdout))
    if result.returncode != 0 or observed != {receipt["core_sha"]}:
        raise PluginAssetsError("UI hosted gate did not prove the exact producer checkout")


def verified_artifact(vault: Path, artifact: Path, *, previous: bool = False) -> dict:
    for directory in (artifact, artifact / "plugin"):
        if directory_problem(directory):
            raise PluginAssetsError(f"artifact directory is missing, indirect or misshapen: {directory}")
    receipt_path = artifact / "pair-receipt.json"
    if shipped_file_problem(receipt_path):
        raise PluginAssetsError("artifact receipt must be a regular file")
    contract_check = ["--artifact-only"] if previous else ["--core-root", str(vault)]
    result = subprocess.run(
        [str(vault / ".venv/bin/python"), str(vault / "tools/release_pair_receipt.py"),
         "verify", "--receipt", str(receipt_path), "--artifact-dir", str(artifact),
         *contract_check],
        capture_output=True, text=True, timeout=60, env=_clean_git_env(),
    )
    if result.returncode != 0:
        raise PluginAssetsError("Core refused the artifact receipt: " + result.stderr.strip())
    return json.loads(receipt_path.read_text(encoding="utf-8"))


def verify_published_artifact(artifact: Path, receipt: dict) -> None:
    """Bind the local bytes to the artifact actually published by the green run."""
    expected_name = f"learningos-pair-{receipt['core_sha'][:12]}-{receipt['ui_sha'][:12]}"
    result = subprocess.run(
        ["gh", "api", f"repos/Aram164/LearningOS/actions/runs/{receipt['workflow_run_id']}/artifacts?per_page=100"],
        capture_output=True, text=True, timeout=60,
    )
    try:
        payload = json.loads(result.stdout)
        matches = [row for row in payload["artifacts"] if row["name"] == expected_name and not row["expired"]]
        if result.returncode != 0 or len(matches) != 1 or payload["total_count"] > 100:
            raise ValueError("published artifact is unavailable or ambiguous")
        published = matches[0]
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", published.get("digest", "")):
            raise ValueError("published ZIP has no verifiable digest")
    except (ValueError, KeyError, TypeError) as exc:
        raise PluginAssetsError("published release artifact could not be established") from exc
    with tempfile.TemporaryDirectory(prefix="learningos-accepted-artifact-") as directory:
        archive_path = Path(directory) / "release.zip"
        with archive_path.open("wb") as stream:
            download = subprocess.run(
                ["gh", "api", f"repos/Aram164/LearningOS/actions/artifacts/{published['id']}/zip"],
                stdout=stream, stderr=subprocess.PIPE, timeout=120,
            )
        if download.returncode != 0 or "sha256:" + _sha256(archive_path) != published["digest"]:
            raise PluginAssetsError("published artifact ZIP digest could not be verified")
        expected = {"pair-receipt.json", *(f"plugin/{name}" for name in receipt["shipped_asset_sha256"])}
        with zipfile.ZipFile(archive_path) as archive:
            files = [info.filename for info in archive.infolist() if not info.is_dir()]
            if len(files) != len(set(files)) or set(files) != expected:
                raise PluginAssetsError("published artifact inventory differs from the receipt")
            for name in sorted(expected):
                if hashlib.sha256(archive.read(name)).hexdigest() != _sha256(artifact / name):
                    raise PluginAssetsError(f"local {name} differs from the published artifact")


def verify_legacy_local_metadata(destination: Path, previous: Path, old: dict,
                                 installed_hashes: dict[str, str], *, core_root: Path) -> dict:
    """Classify local stamps beside hosted-identical runtime bytes.

    This is a before-state classification, never a replacement release receipt.
    A local Core stamp must name the same commit or a verified ancestor of the
    previous hosted Core. Apart from that stamp and Node version, every metadata
    value (including inventories and clean flags) must equal the previous hosted
    artifact. The caller still verifies that artifact's publication before any
    update and preserves the exact local bytes in an explicit rollback directory.
    """
    expected = old["shipped_asset_sha256"]
    if (set(expected) != {"main.js", "styles.css", "manifest.json", "build-info.json"}
            or set(installed_hashes) != set(expected)
            or any(installed_hashes[name] != digest for name, digest in expected.items()
                   if name != "build-info.json")):
        raise PluginAssetsError("installed before-state differs from the previous receipt's runtime assets")
    try:
        local = json.loads((destination / "build-info.json").read_text(encoding="utf-8"))
        hosted = json.loads((previous / "plugin/build-info.json").read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise PluginAssetsError("legacy local build metadata could not be read") from exc
    if not isinstance(local, dict) or not isinstance(hosted, dict):
        raise PluginAssetsError("legacy local build metadata must be an object")
    identities = {
        "schema_version": 5, "source_revision": old["ui_sha"], "core_revision": old["core_sha"],
        "source_dirty": False, "core_dirty": False,
        "source_fingerprint": old["runtime_source_fingerprint"],
        "bundle_sha256": expected["main.js"], "stylesheet_sha256": expected["styles.css"],
    }
    stamps = {"node_version", "core_revision"}
    without_stamps = lambda value: json.dumps(
        {key: item for key, item in value.items() if key not in stamps}, sort_keys=True)
    node_versions = (local.get("node_version"), hosted.get("node_version"))
    inventories = (hosted.get("modules"), hosted.get("stylesheet_modules"))
    if (any(hosted.get(key) != value or type(hosted.get(key)) is not type(value)
            for key, value in identities.items())
            or any(local.get(key) != value or type(local.get(key)) is not type(value)
                   for key, value in identities.items() if key != "core_revision")
            or without_stamps(local) != without_stamps(hosted)
            or any(not isinstance(value, str) or not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", value)
                   for value in node_versions)
            or any(not isinstance(items, list) or not items
                   or any(not isinstance(item, str) or not item for item in items)
                   for items in inventories)):
        raise PluginAssetsError("legacy local build metadata differs beyond permitted Core and Node stamps")
    local_core, hosted_core = local.get("core_revision"), old["core_sha"]
    try:
        for revision in (local_core, hosted_core):
            if not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{40}", revision):
                raise PluginAssetsError("legacy Core stamps must name full commit revisions")
            result = subprocess.run(["git", "cat-file", "-t", revision], cwd=core_root,
                                    capture_output=True, text=True, timeout=30,
                                    env=_clean_git_env())
            if result.returncode != 0 or result.stdout.strip() != "commit":
                raise PluginAssetsError("legacy Core stamp is not a known commit in the selected vault")
        ancestor = subprocess.run(["git", "merge-base", "--is-ancestor", local_core, hosted_core],
                                  cwd=core_root, capture_output=True, timeout=30,
                                  env=_clean_git_env())
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise PluginAssetsError("legacy Core ancestry could not be verified in the selected vault") from exc
    if ancestor.returncode != 0:
        raise PluginAssetsError("legacy local Core stamp is not an ancestor of the previous hosted Core")
    differences = sorted(key for key in stamps if local.get(key) != hosted.get(key))
    if not differences:
        raise PluginAssetsError("legacy local metadata has no permitted stamp difference")
    return {"local_core_sha": local_core, "previous_hosted_core_sha": hosted_core,
            "core_relation": "same" if local_core == hosted_core else "ancestor",
            "metadata_fields": differences}


def legacy_rollback_destination(rollback: Path, roots: tuple[Path, ...]) -> None:
    """Require a new, explicit evidence directory outside every managed source."""
    if not rollback.is_absolute():
        raise PluginAssetsError("legacy rollback directory must be an absolute path")
    if any(rollback.resolve().is_relative_to(root.resolve()) for root in roots):
        raise PluginAssetsError("legacy rollback directory must be outside source, vault and artifacts")
    if rollback.exists() or rollback.is_symlink():
        raise PluginAssetsError("legacy rollback directory already exists; existing evidence is preserved")
    if any(directory_problem(parent) for parent in rollback.parents):
        raise PluginAssetsError("legacy rollback directory requires existing, real parent directories")


def preserve_legacy_rollback(destination: Path, previous: Path, rollback: Path,
                             old: dict, hashes: dict[str, str], classification: dict) -> None:
    """Retain original bytes durably; partial evidence is never discarded."""
    try:
        rollback.mkdir(mode=0o700)
        plugin = rollback / "plugin"
        plugin.mkdir(mode=0o700)
        for name, digest in hashes.items():
            _copy_regular_file(destination / name, plugin / name)
            if "sha256:" + _sha256(plugin / name) != digest:
                raise PluginAssetsError("legacy before-state changed while preserving rollback bytes")
        _copy_regular_file(previous / "pair-receipt.json", rollback / "previous-hosted-pair-receipt.json")
        if {name: "sha256:" + _sha256(destination / name) for name in hashes} != hashes:
            raise PluginAssetsError("legacy before-state changed while preserving rollback bytes")
        _sync_directory(plugin)
        _write_json_durable(rollback / "before-state.json", {
            "schema_version": 1, "type": "learningos-ui-legacy-local-before-state",
            "core_sha": classification["local_core_sha"], "ui_sha": old["ui_sha"],
            "previous_hosted_core_sha": classification["previous_hosted_core_sha"],
            "core_relation": classification["core_relation"],
            "previous_hosted_workflow_run_id": old["workflow_run_id"],
            "previous_hosted_receipt_sha256": "sha256:" + _sha256(rollback / "previous-hosted-pair-receipt.json"),
            "shipped_asset_sha256": hashes,
            "accepted_difference": "build-info.json " + " and ".join(classification["metadata_fields"]) + " only",
        })
        _sync_directory(rollback)
        _sync_directory(rollback.parent)
    except OSError as exc:
        raise PluginAssetsError(f"legacy rollback could not be preserved at {rollback}: {exc}") from exc
    log(f"original legacy plugin bytes preserved at {rollback}")


def _codex_model_overlay(vault: Path) -> bool:
    """Recognize the owner's two runtime settings in the otherwise pinned Core."""
    relative = ".codex/config.toml"
    if directory_problem(vault / ".codex"):
        return False
    baseline = subprocess.run(
        ["git", "show", f"HEAD:{relative}"], cwd=vault, env=_clean_git_env(),
        capture_output=True, timeout=30,
    )
    if baseline.returncode != 0:
        return False
    original = baseline.stdout.decode("utf-8")
    current = _read_regular_bytes(vault / relative).decode("utf-8")
    fields = {"model", "model_reasoning_effort"}
    settings = tomllib.loads(current)
    # This exception applies only to the dedicated flat model config. Keep
    # comments and every other byte outside the two setting lines identical.
    if tomllib.loads(original).keys() != fields or settings.keys() != fields:
        return False
    if any(not isinstance(value, str) or not value.strip() for value in settings.values()):
        return False
    assignments = re.compile(r"(?m)^(?:model|model_reasoning_effort)[ \t]*=[^\r\n]*$")
    return assignments.subn("", original)[1] == assignments.subn("", current)[1] == len(fields) \
        and assignments.sub("", original) == assignments.sub("", current)


def install_accepted_artifact(vault: Path, artifact: Path, previous: Path | None,
                             validate_run: str, ui_run: str, *, dry: bool,
                             legacy_rollback: Path | None = None, ui_root: Path | None = None,
                             allow_pending_ui: bool = False) -> None:
    ui_root = HERE if ui_root is None else ui_root
    receipt = verified_artifact(vault, artifact)
    shipped, owned = read_plugin_assets(ui_root)
    if set(receipt["shipped_asset_sha256"]) != set(shipped):
        raise PluginAssetsError("receipt and shipping manifest inventories differ")
    info = json.loads((artifact / "plugin/build-info.json").read_text(encoding="utf-8"))
    problems = real_vault_install_problems(vault, info, ui_root=ui_root)
    if receipt["core_sha"] != _git_rev_parse(vault) or receipt["ui_sha"] != _git_rev_parse(ui_root):
        problems.append("artifact receipt does not name the current source pair")
    if problems:
        raise PluginAssetsError("; ".join(problems))
    old = verified_artifact(vault, previous, previous=True) if previous is not None else None
    if allow_pending_ui:
        corroborate_hosted_pair(receipt, validate_run, ui_run, allow_pending_ui=True)
    else:
        corroborate_hosted_pair(receipt, validate_run, ui_run)
    verify_published_artifact(artifact, receipt)
    source_journal = ui_root / INSTALL_TRANSACTION
    if source_journal.exists() or source_journal.is_symlink():
        if dry:
            raise PluginAssetsError("dry-run will not recover an interrupted source-output transaction")
        recover_interrupted_install(ui_root, ui_root / "plugin", shipped)
    for root, permitted in ((vault, set()), (ui_root, {"plugin/main.js", "plugin/styles.css", "plugin/build-info.json"})):
        result = subprocess.run(["git", "status", "--porcelain=v1", "-z"], cwd=root,
                                capture_output=True, timeout=30, env=_clean_git_env())
        entries = result.stdout.split(b"\0")[:-1]
        if root == vault and b" M .codex/config.toml" in entries and _codex_model_overlay(vault):
            permitted = {".codex/config.toml"}
        if result.returncode != 0 or any(
                entry[:3] != b" M " or os.fsdecode(entry[3:]) not in permitted for entry in entries):
            problems.append(f"source checkout has unexpected or unknown changes: {root}")
    if problems:
        raise PluginAssetsError("; ".join(problems))
    if unknown_installed_entries(ui_root / "plugin", set(shipped)):
        raise PluginAssetsError("source plugin outputs contain undeclared entries")
    destination = vault / ".obsidian/plugins" / PLUGIN_ID
    # Complete any fully recorded prior transaction only after the new release
    # and previous receipt have been independently checked. Dry-run never recovers.
    preflight_plugin_directory(vault, recover=not dry, source_dir=artifact / "plugin", ui_root=ui_root)
    present = [name for name in shipped if (destination / name).exists()]
    if present and (old is None or set(old["shipped_asset_sha256"]) != set(shipped)):
        raise PluginAssetsError("an existing installation requires its previous verified artifact")
    installed_hashes = {name: "sha256:" + _sha256(destination / name) for name in shipped} if present else {}
    legacy = None
    if present and installed_hashes not in (old["shipped_asset_sha256"], receipt["shipped_asset_sha256"]):
        legacy = verify_legacy_local_metadata(destination, previous, old, installed_hashes,
                                               core_root=vault)
        if legacy_rollback is None:
            raise PluginAssetsError("legacy local installation requires --legacy-rollback DIRECTORY to preserve its original bytes")
        corroborate_release_pair(old)
        verify_published_artifact(previous, old)
        legacy_rollback_destination(legacy_rollback, (vault, ui_root, artifact, previous))
    before_owned = {name: _hash_or_missing(destination / name) for name in owned}
    expected = {name: receipt["shipped_asset_sha256"][name].removeprefix("sha256:") for name in shipped}
    if _sha256(ui_root / "plugin/manifest.json") != expected["manifest.json"]:
        raise PluginAssetsError("accepted artifact would change the source manifest")
    if legacy:
        if dry:
            log(f"legacy local metadata transition verified ({', '.join(legacy['metadata_fields'])}); "
                f"original bytes would be preserved at {legacy_rollback}")
        else:
            preserve_legacy_rollback(destination, previous, legacy_rollback, old, installed_hashes, legacy)
    before_hashes = {name: installed_hashes[name].removeprefix("sha256:") if present else None
                     for name in shipped}
    copy_shipped_plugin(destination, shipped, dry, source_dir=artifact / "plugin", expected_hashes=expected,
                        expected_old_hashes=before_hashes)
    # Keep the checkout's declared build outputs aligned: Core Diagnostics and
    # the ordinary install-status command compare against these exact files.
    # No implementation source is copied from the artifact.
    copy_shipped_plugin(ui_root / "plugin", shipped, dry,
                        source_dir=artifact / "plugin", expected_hashes=expected)
    if not dry:
        if before_owned != {name: _hash_or_missing(destination / name) for name in owned}:
            raise PluginAssetsError("vault-owned settings changed during artifact installation")
        smoke_test_cli(vault)
    log("accepted artifact installed" if not dry else "accepted artifact dry-run passed")
    log("declared source build outputs match the receipt; implementation source and vault settings were preserved")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--vault", default=None,
                    help="vault root (default: ../repository next to obsidian-ui/)")
    ap.add_argument("--ui-root", type=Path,
                    help="certified UI checkout for accepted-artifact installation from a separate installer checkout")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--skip-tests", action="store_true",
                    help="skip the Node UI test suite (not recommended)")
    ap.add_argument("--node", default=None,
                    help="absolute Node executable for the UI test gate")
    ap.add_argument("--ecosystem", action="store_true",
                    help="install pinned Agentic Copilot, Omnisearch, Text Extractor, and PDF++")
    ap.add_argument("--accepted-artifact", type=Path,
                    help="install a published receipt-bound hosted release without a local rebuild")
    ap.add_argument("--local-build", action="store_true",
                    help="explicitly install a local development build instead of --accepted-artifact")
    ap.add_argument("--previous-artifact", type=Path,
                    help="verified before-state authority for an existing installation")
    ap.add_argument("--legacy-rollback", type=Path,
                    help="new absolute directory preserving a legacy local install with only Node-version or verified ancestral Core stamps")
    ap.add_argument("--validate-run", help="successful hosted validate run for the accepted Core SHA")
    ap.add_argument("--ui-run", help="successful UI CI run that checked the accepted Core SHA")
    ap.add_argument("--allow-pending-ui", action="store_true",
                    help="allow in-progress standalone UI CI only with a successful exact-pair UI and rendered check")
    args = ap.parse_args()

    if args.accepted_artifact:
        if args.local_build:
            ap.error("--accepted-artifact cannot combine with --local-build")
        if args.skip_tests or args.ecosystem or not args.validate_run or not args.ui_run:
            ap.error("--accepted-artifact requires --validate-run and --ui-run and cannot combine with --skip-tests or --ecosystem")
        ui_root = args.ui_root.resolve() if args.ui_root else HERE
        vault = Path(args.vault).resolve() if args.vault else (ui_root.parent / "repository").resolve()
        try:
            install_accepted_artifact(vault, args.accepted_artifact.absolute(),
                                      args.previous_artifact.absolute() if args.previous_artifact else None,
                                      args.validate_run, args.ui_run, dry=args.dry_run,
                                      legacy_rollback=args.legacy_rollback.absolute() if args.legacy_rollback else None,
                                      ui_root=ui_root, allow_pending_ui=args.allow_pending_ui)
        except (PluginAssetsError, OSError, ValueError, subprocess.SubprocessError) as exc:
            sys.exit(f"install: accepted artifact refused: {exc}")
        return 0
    if args.previous_artifact or args.validate_run or args.ui_run or args.ui_root or args.allow_pending_ui:
        ap.error("artifact provenance options require --accepted-artifact")
    if not args.local_build:
        ap.error("install requires --accepted-artifact (recommended) or explicit --local-build")

    if not args.skip_tests:
        run_ui_tests(args.node)

    vault = Path(args.vault).resolve() if args.vault \
        else (HERE.parent / "repository").resolve()
    if not vault.is_dir():
        sys.exit(f"install: vault not found: {vault}")
    is_live = (vault / "system" / "ARCHITECTURE.md").is_file()
    log(f"vault: {vault} ({'LIVE LearningOS repository' if is_live else 'fixture/other'})")

    # A real-vault install is the one place an unproven artifact can reach a
    # place Aram actually studies from. It requires proof the deterministic
    # build check just passed (not merely that some earlier build succeeded),
    # and that both repositories are clean and their revisions agree with what
    # that just-verified build-info.json records. A fixture/dry-run install
    # needs none of this — it is a disposable target, never the real vault.
    if is_live and not args.dry_run:
        node_bin = resolve_node(args.node)
        log("real-vault install: running the deterministic build check before anything is written")
        check = subprocess.run(
            [node_bin, str(HERE / "scripts" / "check-build.mjs")],
            cwd=HERE, capture_output=True, text=True, timeout=180,
        )
        if check.returncode != 0:
            print(check.stdout)
            print(check.stderr, file=sys.stderr)
            sys.exit("install: deterministic build check FAILED — refusing a "
                     "real-vault install; nothing was written")
        try:
            build_info = json.loads(
                (HERE / "plugin" / "build-info.json").read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            sys.exit(f"install: cannot read plugin/build-info.json after the "
                     f"build check: {exc}")
        problems = real_vault_install_problems(vault, build_info)
        if problems:
            sys.exit(
                "install: refusing a real-vault install — nothing was written:\n  "
                + "\n  ".join(problems)
            )
        log("real-vault install: both repositories are clean and their "
            "revisions match the verified build ✓")

    # Before any new install state is written. A real run may first finish a
    # fully evidenced recovery from a killed prior install; dry-run never does.
    try:
        preflight_plugin_directory(vault, recover=not args.dry_run)
    except PluginRecoveryError as exc:
        sys.exit(f"install: {exc}")
    except PluginAssetsError as exc:
        sys.exit(f"install: {exc}; nothing was written.")
    shipped, _vault_owned = read_plugin_assets()

    # Promote and verify the complete plugin before enabling it or changing
    # vault settings.  A failed fresh install must not leave an enabled plugin
    # id whose directory does not exist.
    try:
        copy_shipped_plugin(vault / ".obsidian" / "plugins" / PLUGIN_ID,
                            shipped, args.dry_run)
    except PluginAssetsError as exc:
        sys.exit(f"install: {exc}")
    merge_app_json(vault, args.dry_run)
    merge_core_plugins(vault, args.dry_run)
    ecosystem_ids = install_ecosystem(vault, args.dry_run) if args.ecosystem else []
    enable_plugins(vault, args.dry_run, ecosystem_ids)
    copy_tree(HERE / "bases", vault / "bases", "*.base", args.dry_run)
    verify_gitignore(vault)
    if not args.dry_run:
        smoke_test_cli(vault)

    log("done. Open the vault in Obsidian; if it asks, turn OFF Restricted "
        "mode to activate the LearningOS UI plugin. If Obsidian is already "
        "running, reload it (Cmd+R) to pick up a new plugin build. The "
        "dashboard is the home view on every launch — behaviour toggles live "
        "in Settings → LearningOS UI (generated/reading-room.md stays the "
        "plain-text fallback for other editors).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
