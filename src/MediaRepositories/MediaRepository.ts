import { IEntity } from "../EntityFactory";
import { DeepPartial, UnicastServer } from "../UnicastServer";
import { MediaKind, MediaRecord } from "../MediaRecord";
import { ISubtitlesRepository } from "../Subtitles/SubtitlesRepository";
import { CacheOptions } from '../MediaScrapers/ScraperCache';
import { MediaRecordFilter } from './ScanConditions';
import { MediaSyncReportConfigurable, MediaSyncSnapshot, MediaSyncTask } from '../MediaSync';
import { LoggerInterface } from 'clui-logger';

export enum VirtualRepositoryState {
    Online = 'online',
    Offline = 'offline',
    Unknown = 'unknown',
}

export interface MatchOverrideTarget {
    kind : MediaKind;
    scraper : string;
}

export interface MatchOverrideResult {
    path : string;
    record : MediaRecord;
}

export interface MediaMountInfo {
    name : string;
    displayName : string;
    mountable : boolean;
}

export interface IVirtualRepository {
    name: string;
    displayName: string;
    state: VirtualRepositoryState
}

// Why an Interface and an abstract class, I hear you asking?
// Because abstract classes in TypeScript don't allow, for some weird reason, optional methods, while interfaces do
// And thus with an interface we retain all the good static typing, and with the abstract class we get to implement any default behaviour
export interface IMediaRepository {
    server : UnicastServer;

    name : string;

    readonly indexable : boolean;

    readonly searchable : boolean;

    readonly ignoreUnreachableMedia : boolean;

    subtitles ?: ISubtitlesRepository;

    hasMediaKind ( kind : MediaKind ) : boolean;

    available () : Promise<boolean>;

    listVirtualRepositories ? () : Promise<IVirtualRepository[] | null>;

    scan<T extends MediaRecord> ( filterKind ?: MediaKind[], snapshot ?: MediaSyncSnapshot, refreshConditions ?: MediaRecordFilter[], cache ?: CacheOptions, reporter ?: MediaSyncTask | LoggerInterface ) : AsyncIterable<T>;

    search<T extends MediaRecord> ( query : string ) : Promise<T[]>;

    watch ? ( kind : MediaKind, id : string, watched ?: boolean ) : Promise<void>;

    /**
     * Whether the storage that holds the record's original sources is online.
     *
     * Note: this does not take the source cache into account. Cached sources
     * are assumed to live on always-on storage, so a record that is cached can
     * be played even when this returns false, and its mount does not need to be
     * activated. Callers about to play media should check the cache first, as
     * `MediaManager.ensureMediaOnline` does.
     */
    isMediaReachable ( record : MediaRecord ) : Promise<boolean>;

    /**
     * Describes the storage mount that holds the record's media, or null when
     * the repository has no notion of mounts for it.
     */
    getMediaMount ( record : MediaRecord ) : Promise<MediaMountInfo | null>;

    /**
     * Brings the storage that holds the record's media online. Resolves to
     * true only when the operation succeeded.
     *
     * Must only be called as the result of an explicit user request, never
     * automatically.
     */
    mountMedia ( record : MediaRecord ) : Promise<boolean>;

    unmountMedia ( record : MediaRecord ) : Promise<boolean>;

    getRepositoryPaths ( record : MediaRecord ) : string[];

    setPreferredMedia ( kind : MediaKind, matchedId : string, preferredId : string ) : void;

    getPreferredMedia ( kind : MediaKind, matchedId : string ) : string;

    getPreferredMediaArt ( kind : MediaKind, id : string, key : string ) : string;

    setPreferredMediaArt ( kind : MediaKind, id : string, key : string, url : string ) : void;

    getCustomization<R extends MediaRecord> ( record : R ) : Promise<DeepPartial<R>>;

    saveCustomization<R extends MediaRecord> ( record : R, customization : DeepPartial<R> ) : Promise<void>;

    canOverrideMatch ( report : MediaSyncReportConfigurable ) : Promise<MatchOverrideTarget | null>;

    overrideMatch ( report : MediaSyncReportConfigurable, id : string ) : Promise<MatchOverrideResult>;

    toJSON () : any;
}

export abstract class MediaRepository implements IEntity, IMediaRepository {
    server : UnicastServer;

    public name : string;

    public abstract readonly indexable : boolean;

    public abstract readonly searchable : boolean;

    public abstract readonly ignoreUnreachableMedia : boolean;

    public readonly subtitles ?: ISubtitlesRepository;

    hasMediaKind ( kind : MediaKind ) : boolean {
        return true;
    }

    available () : Promise<boolean> {
        return Promise.resolve( true );
    }

    isMediaReachable ( record : MediaRecord ) : Promise<boolean> {
        return Promise.resolve( true );
    }

    getMediaMount ( record : MediaRecord ) : Promise<MediaMountInfo | null> {
        return Promise.resolve( null );
    }

    mountMedia ( record : MediaRecord ) : Promise<boolean> {
        return Promise.resolve( false );
    }

    unmountMedia ( record : MediaRecord ) : Promise<boolean> {
        return Promise.resolve( false );
    }

    abstract getRepositoryPaths ( record : MediaRecord ) : string[];

    abstract scan<T extends MediaRecord> ( filterKind ?: MediaKind[], snapshot ?: MediaSyncSnapshot, refreshConditions ?: MediaRecordFilter[], cache ?: CacheOptions, reporter ?: MediaSyncTask | LoggerInterface ) : AsyncIterable<T>;

    abstract search<T extends MediaRecord> ( query : string ) : Promise<T[]>;

    abstract getPreferredMediaArt ( kind : MediaKind, id : string, key : string ) : string;

    abstract setPreferredMediaArt ( kind : MediaKind, id : string, key : string, url : string ) : void;

    abstract setPreferredMedia ( kind : MediaKind, matchedId : string, preferredId : string );

    abstract getPreferredMedia ( kind : MediaKind, matchedId : string ) : string;

    abstract getCustomization<R extends MediaRecord> ( record : R ) : Promise<DeepPartial<R>>;

    abstract saveCustomization<R extends MediaRecord> ( record : R, customization : DeepPartial<R> ) : Promise<void>;

    canOverrideMatch ( report : MediaSyncReportConfigurable ) : Promise<MatchOverrideTarget | null> {
        return Promise.resolve( null );
    }

    overrideMatch ( report : MediaSyncReportConfigurable, id : string ) : Promise<MatchOverrideResult> {
        return Promise.reject( new Error( `Repository "${ this.name }" does not support overriding matches.` ) );
    }

    toJSON () : any {
        const json : any = {
            ...this
        };

        delete json.server;
        delete json.subtitles;

        return json;
    }
}
