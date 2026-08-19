export class InputError extends Error {
    exitCode = 2;
    constructor(message) {
        super(message);
        this.name = 'InputError';
    }
}
