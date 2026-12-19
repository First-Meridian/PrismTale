type PageProps = {
  title: string;
  note: string;
  chips?: string[];
};

/** Placeholder page shell. Every route renders one until its milestone lands. */
export function Page({ title, note, chips = [] }: PageProps) {
  return (
    <section className="mx-auto max-w-3xl">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-ui-dim">{note}</p>

      {chips.length > 0 && (
        <div className="mt-6 flex flex-wrap gap-2">
          {chips.map((chip) => (
            <span
              key={chip}
              className="rounded border border-ui-line bg-ui-panel px-2 py-1 font-mono text-xs text-ui-dim"
            >
              {chip}
            </span>
          ))}
        </div>
      )}

      <div className="mt-8 rounded-lg border border-dashed border-ui-line p-10 text-center text-sm text-ui-dim">
        空壳（M0）
      </div>
    </section>
  );
}
