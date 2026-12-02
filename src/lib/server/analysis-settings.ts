import { AnalysisSettingsError } from '#modules/git-providers';

/**
 * Branch patterns of a settings form: one hidden input per tag (`branches`) with JavaScript, a
 * comma separated text field (`branchesText`) without it.
 */
export function readBranchPatterns(form: FormData, name = 'branches'): string[] {
  const tags = form.getAll(name).map(String);
  const text = String(form.get(`${name}Text`) ?? '');
  return [...tags, ...text.split(/[,\s]+/)].map((pattern) => pattern.trim()).filter(Boolean);
}

/** `{ branches?: code, tools?: code }` of a failed save; anything else is a bug and is rethrown. */
export function analysisFieldErrors(error: unknown): {
  code: string;
  fields: Record<string, string>;
} {
  if (error instanceof AnalysisSettingsError) {
    return { code: error.code, fields: { ...error.fields } };
  }
  throw error;
}
