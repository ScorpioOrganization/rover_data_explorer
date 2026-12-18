// Literals that are not UI text: a prop typed as a union of string literals.
function Badge(p: { icon: "add" | "close" }) {
  return <span data-icon={p.icon}></span>;
}

export function Identifiers() {
  return <Badge icon="close" />;
}
