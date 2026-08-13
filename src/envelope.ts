export type Severity = 'error' | 'warn' | 'info';

export type Finding = {
  rule: string;
  severity: Severity;
  message: string;
  product?: string;
  locale?: string;
  file?: string;
  key?: string;
  data?: Record<string, unknown>;
};

export type Verdict = 'OK' | 'FINDINGS' | 'ERROR';

export type Envelope = {
  command: string;
  verdict: Verdict;
  findings: Finding[];
  meta: Record<string, unknown>;
};

export function makeEnvelope(
  command: string,
  findings: Finding[],
  meta: Record<string, unknown>,
): Envelope {
  return {
    command,
    verdict: findings.length === 0 ? 'OK' : 'FINDINGS',
    findings,
    meta,
  };
}

export function emit(envelope: Envelope): void {
  process.stdout.write(JSON.stringify(envelope, null, 2) + '\n');
}
