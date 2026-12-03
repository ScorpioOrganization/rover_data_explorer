// Text given to a string prop of a component is UI text.
function Badge(p: { title: string }) {
  return <span>{p.title}</span>;
}

export function PropText() {
  return <Badge title="Hello there" />;
}
