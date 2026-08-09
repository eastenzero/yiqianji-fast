/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_TRIAL_AI_API_BASE?: string;
  readonly VITE_TRIAL_OCR_API_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
