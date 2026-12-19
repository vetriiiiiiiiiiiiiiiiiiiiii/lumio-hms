/**
 * Lumio HMS design tokens (brand spec §25). Use these, never ad-hoc hex values.
 * Contrast: primary text #18252E on #FFFFFF ≈ 15:1; secondary #687782 on #FFFFFF ≈ 4.6:1 (AA body).
 */
export const colors = {
  primary: '#087F68',
  primaryHover: '#066B58',
  primarySubtle: '#E6F3F0',
  navy: '#172B3A',
  background: '#F5F7F8',
  surface: '#FFFFFF',
  textPrimary: '#18252E',
  textSecondary: '#687782',
  success: '#16845B',
  warning: '#D99A27',
  critical: '#D64545',
  border: '#E3E9EC',
} as const;

export const typography = {
  fontFamily: "Inter, 'Segoe UI', system-ui, -apple-system, sans-serif",
  monoFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', Consolas, monospace",
  sizes: { xs: '12px', sm: '13px', base: '14px', md: '16px', lg: '18px', xl: '22px', '2xl': '28px' },
  weights: { regular: 400, medium: 500, semibold: 600 },
} as const;

/** 4px spacing grid. */
export const spacing = { 0: '0', 1: '4px', 2: '8px', 3: '12px', 4: '16px', 5: '20px', 6: '24px', 8: '32px', 10: '40px' } as const;

/** Restrained radii: no giant rounded cards. */
export const radii = { sm: '4px', md: '6px', lg: '8px' } as const;

export const shadows = {
  sm: '0 1px 2px rgba(23, 43, 58, 0.06)',
  md: '0 2px 8px rgba(23, 43, 58, 0.08)',
} as const;

/** Tailwind preset so every app shares the same theme. */
export const tailwindPreset = {
  theme: {
    extend: {
      colors: {
        primary: { DEFAULT: colors.primary, hover: colors.primaryHover, subtle: colors.primarySubtle },
        navy: colors.navy,
        canvas: colors.background,
        surface: colors.surface,
        ink: { DEFAULT: colors.textPrimary, muted: colors.textSecondary },
        success: colors.success,
        warning: colors.warning,
        critical: colors.critical,
        line: colors.border,
      },
      fontFamily: { sans: typography.fontFamily.split(', '), mono: typography.monoFamily.split(', ') },
      fontSize: typography.sizes,
      borderRadius: radii,
      boxShadow: shadows,
    },
  },
};
