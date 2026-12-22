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
          soft: "var(--ui-soft)",
          hover: "var(--ui-hover)",
        },
      },
    },
  },
  plugins: [],
};
