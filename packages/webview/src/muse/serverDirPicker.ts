export type ServerDirPickerOpener = (
  initialPath?: string,
) => Promise<string | null>;

let opener: ServerDirPickerOpener | null = null;

export function registerServerDirPicker(next: ServerDirPickerOpener | null): void {
  opener = next;
}

export function pickServerDirectory(initialPath?: string): Promise<string | null> {
  return opener ? opener(initialPath) : Promise.resolve(null);
}
