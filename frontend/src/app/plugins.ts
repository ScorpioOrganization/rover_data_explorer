// Imports every src/**/register.ts once, so a feature folder (a view type, a panel, a menu item)
// registers itself without an edit of a shared file. Imported once by main.tsx.
import.meta.glob("../**/register.ts", { eager: true });
