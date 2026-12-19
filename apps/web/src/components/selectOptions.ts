export type SelectOption = {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
};

export function filterSelectOptions(options: SelectOption[], query: string, allowCustom: boolean) {
  const needle = query.trim().toLocaleLowerCase();
  const filtered = options.filter((option) =>
    `${option.label} ${option.value} ${option.description ?? ""}`.toLocaleLowerCase().includes(needle),
  );
  if (allowCustom && needle && !options.some((option) => option.value === query.trim())) {
    filtered.push({ value: query.trim(), label: `使用「${query.trim()}」`, description: "自定义模型 ID" });
  }
  return filtered;
}

export function nextEnabledOption(options: SelectOption[], current: number, direction: 1 | -1) {
  for (let step = 1; step <= options.length; step++) {
    const index = ((current + direction * step) % options.length + options.length) % options.length;
    if (!options[index].disabled) return index;
  }
  return -1;
}

export function selectMenuPosition(
  anchor: { left: number; top: number; bottom: number; width: number },
  viewport: { left: number; top: number; width: number; height: number },
  desiredWidth: number,
  desiredHeight: number,
) {
  const margin = 8;
  const gap = 5;
  const width = Math.min(Math.max(anchor.width, desiredWidth), Math.max(0, viewport.width - margin * 2));
  const below = Math.max(0, viewport.top + viewport.height - anchor.bottom - margin - gap);
  const above = Math.max(0, anchor.top - viewport.top - margin - gap);
  const upward = below < Math.min(desiredHeight, 240) && above > below;
  const maxHeight = Math.min(360, upward ? above : below);
  const height = Math.min(desiredHeight, maxHeight);
  return {
    width,
    maxHeight,
    left: Math.max(viewport.left + margin, Math.min(anchor.left, viewport.left + viewport.width - width - margin)),
    top: Math.max(viewport.top + margin, upward ? anchor.top - gap - height : Math.min(anchor.bottom + gap, viewport.top + viewport.height - height - margin)),
  };
}
