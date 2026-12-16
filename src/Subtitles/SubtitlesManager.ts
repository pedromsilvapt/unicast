import { SubtitlesProvidersManager } from "./ProvidersManager";
import { UnicastServer } from "../UnicastServer";
import { ISubtitle } from "./Providers/ISubtitlesProvider";
import { MediaRecord } from "../MediaRecord";
import { FallbackSubtitlesRepository, IDatabaseLocalSubtitle, StoreSubtitleOptions } from "./SubtitlesRepository";
import * as fs from 'mz/fs';
import { saveStreamTo } from "../ArtworkCache";

export interface ILocalSubtitle {
    id ?: string;
    releaseName : string;
    language : string;
    format : string;
}

export class SubtitlesManager {
    server : UnicastServer;

    providers : SubtitlesProvidersManager;

    repository : FallbackSubtitlesRepository;

    constructor ( server : UnicastServer ) {
        this.server = server;

        this.providers = new SubtitlesProvidersManager( server );

        this.repository = new FallbackSubtitlesRepository( server );
    }

    /**
     * Subtitles kept by the media repository live next to the media's original
     * files. Makes sure the storage holding them is online, throwing a
     * `MediaMountOffline` error otherwise (or mounting it first, when `mount`
     * is true and the storage can be mounted).
     *
     * `mount` must only be true when the user explicitly asked for it.
     */
    async ensureReachable ( media : MediaRecord, mount : boolean = false ) : Promise<void> {
        const mediaRepository = this.server.repositories.get( media.repository );

        if ( mediaRepository && mediaRepository.subtitles ) {
            await this.server.media.ensureRepositoryOnline( media, mount );
        }
    }

    async get ( media : MediaRecord, id : string, mount : boolean = false ) : Promise<ILocalSubtitle> {
        await this.ensureReachable( media, mount );

        const mediaRepository = this.server.repositories.get( media.repository );

        if ( !mediaRepository || !mediaRepository.subtitles ) {
            return this.repository.get( media, id );
        } else if ( mediaRepository.subtitles.canWrite ) {
            return mediaRepository.subtitles.get( media, id );
        } else {
            const [ native, embedded ] = await Promise.all( [
                mediaRepository.subtitles.get( media, id ),
                this.repository.get( media, id )
            ] );

            return native || embedded;
        }
    }

    async list ( media : MediaRecord, mount : boolean = false ) : Promise<ILocalSubtitle[]> {
        await this.ensureReachable( media, mount );

        const mediaRepository = this.server.repositories.get( media.repository );

        if ( !mediaRepository || !mediaRepository.subtitles ) {
            return this.repository.list( media );
        } else if ( mediaRepository.subtitles.canWrite ) {
            return mediaRepository.subtitles.list( media );
        } else {
            const [ native, embedded ] = await Promise.all( [
                mediaRepository.subtitles.list( media ),
                this.repository.list( media )
            ] );

            return [ ...native, ...embedded ];
        }
    }

    async storeLocalToFile ( media : MediaRecord, subtitle : ILocalSubtitle, file : string ) {
        const reader = await this.read( media, subtitle );

        await saveStreamTo( reader, file );
    }

    async storeRemoteToFile ( subtitle : ISubtitle, file : string ) {
        const reader = await this.providers.download( subtitle );

        await saveStreamTo( reader, file );
    }

    async storeFromFile ( media : MediaRecord, subtitle : ISubtitle, file : string ) {
        const reader = fs.createReadStream( file );

        return this.store( media, subtitle, reader );
    }

    async store ( media : MediaRecord, subtitle : ISubtitle, body ?: Buffer | NodeJS.ReadableStream, options ?: StoreSubtitleOptions ) : Promise<ILocalSubtitle> {
        await this.ensureReachable( media );

        if ( !body ) {
            body = await this.providers.download( subtitle );
        }

        const mediaRepository = this.server.repositories.get( media.repository );

        if ( !mediaRepository || !mediaRepository.subtitles ) {
            return this.repository.store( media, subtitle, body, options );
        } else if ( mediaRepository.subtitles.canWrite ) {
            return mediaRepository.subtitles.store( media, subtitle, body, options );
        } else {
            return this.repository.store( media, subtitle, body, options );
        }
    }

    async updateFromFile ( media : MediaRecord, subtitle : ILocalSubtitle, file : string ) {
        const reader = fs.createReadStream( file );

        await this.server.subtitles.update( media, subtitle, reader );
    }

    async update ( media : MediaRecord, subtitle : ILocalSubtitle, data : Buffer | NodeJS.ReadableStream ) : Promise<ILocalSubtitle> {
        await this.ensureReachable( media );

        const mediaRepository = this.server.repositories.get( media.repository );

        if ( !mediaRepository || !mediaRepository.subtitles ) {
            return this.repository.update( media, subtitle as IDatabaseLocalSubtitle, data );
        } else if ( mediaRepository.subtitles.canWrite ) {
            return mediaRepository.subtitles.update( media, subtitle, data );
        } else {
            return this.repository.update( media, subtitle as IDatabaseLocalSubtitle, data );
        }
    }

    async rename ( media : MediaRecord, subtitle : ILocalSubtitle, name : string ) : Promise<ILocalSubtitle> {
        await this.ensureReachable( media );

        const mediaRepository = this.server.repositories.get( media.repository );

        if ( !mediaRepository || !mediaRepository.subtitles || !mediaRepository.subtitles.canWrite ) {
            throw new Error( `Fallback repository does not support yet renaming subtitles.` );
        } else {
            if ( mediaRepository.subtitles.canWrite && mediaRepository.subtitles.rename ) {
                return mediaRepository.subtitles.rename( media, subtitle, name );
            } else {
                throw new Error( `Subtitles Repository "${ mediaRepository.subtitles.constructor.name }" does not support yet renaming subtitles.` );
            }
        }
    }

    async duplicate ( media : MediaRecord, subtitle : ILocalSubtitle ) : Promise<ILocalSubtitle> {
        const mediaRepository = this.server.repositories.get( media.repository );

        // Subtitles that live in the fallback repository must be duplicated there
        const isFallback = !mediaRepository || !mediaRepository.subtitles || !mediaRepository.subtitles.canWrite
            || await this.repository.has( media, subtitle.id );

        if ( !isFallback && mediaRepository.subtitles.duplicate ) {
            return mediaRepository.subtitles.duplicate( media, subtitle );
        }

        // Local formats have a leading dot (from `path.extname`), while `store` expects it without.
        // The repository appends a counter to the name if a file with it already exists.
        // A copy keeps the original's naming, so the language is never appended to it.
        return this.store( media, {
            releaseName: subtitle.releaseName,
            format: subtitle.format.replace( /^\./, '' ),
            language: subtitle.language,
        } as ISubtitle, await this.read( media, subtitle ), { appendLanguage: false } );
    }

    async delete ( media : MediaRecord, subtitle : ILocalSubtitle ) : Promise<void> {
        await this.ensureReachable( media );

        const mediaRepository = this.server.repositories.get( media.repository );

        if ( !mediaRepository || !mediaRepository.subtitles ) {
            return this.repository.delete( media, subtitle as IDatabaseLocalSubtitle );
        } else if ( mediaRepository.subtitles.canWrite ) {
            return mediaRepository.subtitles.delete( media, subtitle );
        } else {
            return this.repository.delete( media, subtitle as IDatabaseLocalSubtitle );
        }
    }

    async read ( media : MediaRecord, subtitle : ILocalSubtitle ) : Promise<NodeJS.ReadableStream> {
        await this.ensureReachable( media );

        const mediaRepository = this.server.repositories.get( media.repository );

        if ( !mediaRepository || !mediaRepository.subtitles ) {
            return this.repository.read( media, subtitle as IDatabaseLocalSubtitle );
        } else {
            if ( await this.repository.has( media, subtitle.id ) ) {
                return this.repository.read( media, subtitle as IDatabaseLocalSubtitle );
            } else {
                return mediaRepository.subtitles.read( media, subtitle );
            }
        }
    }
}
