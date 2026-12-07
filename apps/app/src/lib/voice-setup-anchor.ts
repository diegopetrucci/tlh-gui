let startAnchor: HTMLElement | null = null;

export function noteVoiceSetupStartAnchor(element: HTMLElement | null): void {
  startAnchor = element;
}

export function takeVoiceSetupStartAnchor(): HTMLElement | null {
  const anchor = startAnchor;
  startAnchor = null;
  return anchor?.isConnected === true ? anchor : null;
}
