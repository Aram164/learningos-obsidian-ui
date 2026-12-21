import type { DesignScreens } from '../screens';
import { renderDeskAtlas } from './atlas';
import { renderDeskCapture } from './capture';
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
  capture: renderDeskCapture,
  atlas: renderDeskAtlas,
};
