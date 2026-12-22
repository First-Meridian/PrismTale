/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ui: {
          bg: "rgb(var(--ui-bg-rgb) / <alpha-value>)",
          panel: "rgb(var(--ui-panel-rgb) / <alpha-value>)",
          elevated: "rgb(var(--ui-elevated-rgb) / <alpha-value>)",
          inset: "rgb(var(--ui-inset-rgb) / <alpha-value>)",
          line: "rgb(var(--ui-line-rgb) / <alpha-value>)",
          ink: "rgb(var(--ui-ink-rgb) / <alpha-value>)",
          dim: "rgb(var(--ui-dim-rgb) / <alpha-value>)",
          accent: "rgb(var(--ui-accent-rgb) / <alpha-value>)",
          // Already carry their own alpha: use without a /opacity modifier.
          faint: "var(--ui-faint)",
          soft: "var(--ui-soft)",
          hover: "var(--ui-hover)",
          selected: "var(--ui-selected)",
          "accent-soft": "var(--ui-accent-soft)",
          "accent-border": "var(--ui-accent-border)",
          success: "var(--ui-success)",
          "success-soft": "var(--ui-success-soft)",
          "success-border": "var(--ui-success-border)",
          warning: "var(--ui-warning)",
          "warning-soft": "var(--ui-warning-soft)",
          "warning-border": "var(--ui-warning-border)",
          danger: "var(--ui-danger)",
          "danger-soft": "var(--ui-danger-soft)",
          "danger-border": "var(--ui-danger-border)",
        },
      },
      fontFamily: {
        sans: "var(--ui-font)",
        display: "var(--ui-font-display)",
        mono: "var(--ui-font-mono)",
      },
      // Chinese needs more leading than Tailwind's Latin defaults.
      fontSize: {
        xs: ["12px", { lineHeight: "1.65" }],
        sm: ["14px", { lineHeight: "1.65" }],
      },
    },
  },
  plugins: [],
};
