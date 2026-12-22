/** An open book whose facing page has scattered into light. */
export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <path className="brand-mark-page" d="M14.6 27 4.4 23.3V7.4L14.6 11.1Z" strokeWidth="1.8" strokeLinejoin="round" />
      <g strokeWidth="0.9" strokeLinejoin="round">
        <path d="M17 26.6V11.2L20.2 7Z" fill="var(--ui-hue-amber)" stroke="var(--ui-hue-amber)" />
        <path d="M17.7 26.7 22.5 7.9 25.2 10.6Z" fill="var(--ui-hue-coral)" stroke="var(--ui-hue-coral)" />
        <path d="M18.6 26.9 26.5 12.7 28.3 16.4Z" fill="var(--ui-hue-blue)" stroke="var(--ui-hue-blue)" />
        <path d="M19.7 27.2 28.8 18.9 29.2 22.7Z" fill="var(--ui-hue-teal)" stroke="var(--ui-hue-teal)" />
      </g>
    </svg>
  );
}
