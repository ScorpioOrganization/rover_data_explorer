// Literals that are not UI text: a prop typed as a union of string literals, and an i18n key.
function Badge(p: { icon: "add" | "close"; title: string }) {
  return <span data-icon={p.icon}>{p.title}</span>;
}

export function Identifiers() {
  return <Badge icon="close" title="area.someKey" />;
}
