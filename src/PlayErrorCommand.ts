/**
 * Values made available to the `hooks.onPlayError` command, both as
 * `${placeholders}` (when the command is an array of arguments) and as
 * environment variables (see `playErrorCommandEnvironment`).
 */
export interface PlayErrorCommandVariables {
    device : string;
    mediaKind : string;
    mediaId : string;
    mediaTitle : string;
    error : string;
}

/**
 * Environment variables passed to the play error command. Their names are also
 * the placeholder names, so `${device}` works in both forms: the shell expands
 * it in a string command, and `interpolatePlayErrorCommand` replaces it in an
 * array command. Missing values are passed as empty strings.
 */
export function playErrorCommandEnvironment ( variables : PlayErrorCommandVariables ) : Record<string, string> {
    return {
        device: variables.device ?? '',
        mediaKind: variables.mediaKind ?? '',
        mediaId: variables.mediaId ?? '',
        mediaTitle: variables.mediaTitle ?? '',
        error: variables.error ?? '',
    };
}

/**
 * Replaces the `${device}`, `${mediaKind}`, `${mediaId}`, `${mediaTitle}` and
 * `${error}` placeholders in each argument. Unknown placeholders are left untouched.
 */
export function interpolatePlayErrorCommand ( args : string[], variables : PlayErrorCommandVariables ) : string[] {
    const env = playErrorCommandEnvironment( variables );

    return args.map( arg => arg.replace( /\$\{(device|mediaKind|mediaId|mediaTitle|error)\}/g, ( _, key ) => env[ key ] ) );
}
