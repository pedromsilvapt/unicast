export default interface Config {
    name: string;
    storage: string;

    mediaCache?: {
        /** Folder where cached media sources are copied to. Defaults to `<storage>/cache/media` when empty */
        path?: string;
    };

    primaryLanguage: string;
    secondaryLanguages: string[];

    server: {
        port: number
    };
    
    ssl: {
        enabled: boolean;
        key: string;
        certificate: string;
        passphrase: string;
        port: number;
    };

    database: {
        db: string;
        host: string;
        port: number
    };

    receivers: {
        scan: boolean
        default: boolean
        list: {
            name: string;
            type: string;

            [ other : string ] : any;
        }[]
    }[];

    /** Commands run on server events */
    hooks?: {
        onStart?: string;
        onClose?: string;
        /** Command run (delayed) when a play session fails to start. A string runs through the shell, an array is executed directly */
        onPlayError?: string | string[];
        /** Seconds to wait before running onPlayError (a successful play of the same media on the same receiver cancels it). Defaults to 30 */
        onPlayErrorDelay?: number;
    };

    providers: {
        name: string;
        type: string;

        [ other : string ] : any;
    }[];

    ffmpeg: {
        path: string;
        externalFilterScripts?: boolean;
        /** SSH options used when running commands on remote mounts (see `remote` on file system mounts) */
        remote?: {
            /** Seconds, defaults to 10 */
            connectTimeout?: number;
            /** Seconds to keep the shared ssh connection open (0 disables multiplexing), defaults to 60 */
            controlPersist?: number;
            /** Folder for the ssh control sockets, defaults to <tmpdir>/unicast-ssh */
            controlPath?: string;
        };
    };

    subtitles?: {
        /** Append the language to the file name of subtitles downloaded from a provider (`Movie.eng.srt`). Defaults to false */
        appendLanguage?: boolean;

        [ other : string ] : any;
    };

    mpv: {
        path: string;
        command: string;
        args ?: string[];
    }
}