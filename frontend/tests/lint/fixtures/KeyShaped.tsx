// A text that looks like an i18n key is still a text: without t() the reader would see the key.
export function KeyShaped() {
  return <p>area.someKey</p>;
}
