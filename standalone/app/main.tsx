import '../styles/app.css';
export type BootStep = 'entry' | 'styles' | 'version' | 'data' | 'fonts' | 'icons' | 'sounds' | 'render';
declare global {
  interface Window {
    __prototypeBoot: {
      styles: Record<string, 'loaded'>;
      signal: AbortSignal;
      clientVersion?: string;
      mark(step: BootStep): void;
      fail(step: BootStep, error?: unknown): void;
      finish(): void;
      finishRescue(): void;
      blockVersion(error: unknown): void;
    };
  }
}

try {
  if (new URLSearchParams(location.search).get('rescue')==='1') await import('./rescue-startup');
  else await import('./workspace-startup');
} catch (error) {
  window.__prototypeBoot.fail('entry',error);
}
