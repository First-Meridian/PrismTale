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
      <p className="mt-2 text-sm text-loom-dim">{note}</p>

      {chips.length > 0 && (
        <div className="mt-6 flex flex-wrap gap-2">
          {chips.map((chip) => (
            <span
              key={chip}
              className="rounded border border-loom-line bg-loom-panel px-2 py-1 font-mono text-xs text-loom-dim"
            >
              {chip}
            </span>
          ))}
        </div>
      )}

      <div className="mt-8 rounded-lg border border-dashed border-loom-line p-10 text-center text-sm text-loom-dim">
        空壳（M0）
      </div>
    </section>
  );
}
