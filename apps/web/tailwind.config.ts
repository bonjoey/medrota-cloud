import type { Config } from 'tailwindcss';

/**
 * ADR-0001: Design Token กลาง — Mobile-First, WCAG 2.1 AA (Contrast >= 4.5:1)
 * สีตาม Shift Type (Color-coded ตามหัวข้อ 7.2 Core UI Components)
 */
const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        // สีหลักจาก Prototype "Smart Nurse Shift" (Figma) ส่วนสีเวรอยู่ที่ lib/shift-style.ts
        brand: {
          DEFAULT: '#1467B3',
          sky: '#3291EA',
          action: '#0085FF',
          sage: '#88B7A4',
          mist: '#E9F7F9',
          rail: '#EFF6FF',
          line: '#93D5E1',
        },
        field: { DEFAULT: '#F4F5F9', border: '#DDDDE8' },
        ink: { DEFAULT: '#1C2A3A', muted: '#5F6368' },
        risk: {
          normal: '#16A34A',
          warning: '#F59E0B',
          critical: '#DC2626',
        },
      },
      fontFamily: { sans: ['Lato', 'Prompt', 'system-ui', 'sans-serif'] },
      fontSize: {
        base: ['14px', '20px'], // ขั้นต่ำ 14px บนมือถือ ตามหัวข้อ 7.1
      },
    },
  },
  plugins: [],
};

export default config;
