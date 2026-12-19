/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ui: {
          bg: "rgb(var(--ui-bg-rgb) / <alpha-value>)",
          panel: "rgb(var(--ui-panel-rgb) / <alpha-value>)",
          line: "rgb(var(--ui-line-rgb) / <alpha-value>)",
          ink: "rgb(var(--ui-ink-rgb) / <alpha-value>)",
          dim: "rgb(var(--ui-dim-rgb) / <alpha-value>)",
        },
      },
    },
  },
  plugins: [],
};
