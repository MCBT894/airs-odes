export function findOutline(items, id, parent = null) {
  for (const [index, item] of items.entries()) {
    if (item.id === id) return { item, index, items, parent };
    const child = findOutline(item.children, id, item);
    if (child) return child;
  }
  return null;
}

export function moveOutline(outline, sourceId, targetId, placement) {
  const source = findOutline(outline, sourceId);
  if (!source || sourceId === targetId || findOutline(source.item.children, targetId)) return false;
  const target = targetId === null ? null : findOutline(outline, targetId);
  if (targetId !== null && !target) return false;

  source.items.splice(source.index, 1);
  let items = outline;
  let index = outline.length;
  if (placement === 'inside' && target) {
    items = target.item.children;
    index = items.length;
  } else if (target) {
    items = target.items;
    index = items.indexOf(target.item) + (placement === 'after' ? 1 : 0);
  }
  items.splice(index, 0, source.item);
  return source.items !== items || source.index !== index;
}
