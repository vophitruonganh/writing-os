export function makeEnvelope(command, findings, meta) {
    return {
        command,
        verdict: findings.length === 0 ? 'OK' : 'FINDINGS',
        findings,
        meta,
    };
}
export function emit(envelope) {
    process.stdout.write(JSON.stringify(envelope, null, 2) + '\n');
}
