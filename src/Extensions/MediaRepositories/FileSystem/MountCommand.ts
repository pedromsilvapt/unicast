/**
 * Values made available to the mount and unmount commands of a file system
 * repository, both as `${placeholders}` (when the command is an array of
 * arguments) and as environment variables (see `mountCommandEnvironment`).
 */
export interface MountCommandVariables {
    name : string;
    path : string;
    displayName : string;
    repository : string;
}

/**
 * Environment variables passed to the mount and unmount commands. Their names
 * are also the placeholder names, so `${mountPath}` works in both forms: the
 * shell expands it in a string command, and `interpolateMountCommand` replaces
 * it in an array command. The path is exposed as `mountPath` because, on
 * Windows, environment variable names are case-insensitive and `path` would
 * override `PATH`. Note that cmd.exe expands `%mountPath%`, not `${mountPath}`.
 */
export function mountCommandEnvironment ( variables : MountCommandVariables ) : Record<string, string> {
    return {
        name: variables.name,
        mountPath: variables.path,
        displayName: variables.displayName,
        repository: variables.repository,
    };
}

/**
 * Replaces the `${name}`, `${mountPath}`, `${displayName}` and `${repository}`
 * placeholders in each argument. Unknown placeholders are left untouched.
 */
export function interpolateMountCommand ( args : string[], variables : MountCommandVariables ) : string[] {
    const env = mountCommandEnvironment( variables );

    return args.map( arg => arg.replace( /\$\{(name|mountPath|displayName|repository)\}/g, ( _, key ) => env[ key ] ?? '' ) );
}
