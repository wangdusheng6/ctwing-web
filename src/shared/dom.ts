export function byId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export function setText(element: HTMLElement | null, text: string): void {
  if (element) element.textContent = text;
}
