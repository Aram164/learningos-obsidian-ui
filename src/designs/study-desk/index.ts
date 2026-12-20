import type { DesignScreens } from '../screens';
import { renderDeskGarden } from './garden';
import { renderDeskHome } from './home';
import { renderDeskLibrary } from './library';
import { renderDeskLearn, renderDeskModuleDetail, renderDeskModuleList } from './modules';
import { renderDeskNav } from './nav';
import { renderDeskUnit } from './unit';

/** Figma file OYWzCiANiWjVWwwu5GTYrz. What is not listed here is restyled, not redrawn. */
export const studyDeskScreens: DesignScreens = {
  nav: renderDeskNav,
  home: renderDeskHome,
  learn: renderDeskLearn,
  moduleList: renderDeskModuleList,
  moduleDetail: renderDeskModuleDetail,
  unit: renderDeskUnit,
  library: renderDeskLibrary,
  garden: renderDeskGarden,
  // Atlas will be wired in Stage E (v3 Atlas walkthrough).
};
