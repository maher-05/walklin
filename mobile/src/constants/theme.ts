import colors from './colors';

export const theme = {
  colors,
  space: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, section: 40 },
  radius: { small: 12, control: 16, card: 24, hero: 32 },
  type: { caption: 12, body: 15, label: 16, heading: 21, title: 32 },
  layout: { maxWidth: 720, minTouch: 48, cameraAspect: 4 / 3 },
} as const;
