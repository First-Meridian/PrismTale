/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        loom: {
          bg: "rgb(var(--loom-bg-rgb) / <alpha-value>)",
          panel: "rgb(var(--loom-panel-rgb) / <alpha-value>)",
          line: "rgb(var(--loom-line-rgb) / <alpha-value>)",
          ink: "rgb(var(--loom-ink-rgb) / <alpha-value>)",
          dim: "rgb(var(--loom-dim-rgb) / <alpha-value>)",
        },
      },
    },
  },
  plugins: [],
};
