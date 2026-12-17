import { IVirtualRepository, MatchOverrideResult, MatchOverrideTarget, MediaMountInfo, MediaRepository, VirtualRepositoryState } from "../../../MediaRepositories/MediaRepository";
import { MediaRecord, MediaKind, isPlayableRecord, PlayableMediaRecord, isMovieRecord, isTvEpisodeRecord, TvEpisodeMediaRecord, MovieMediaRecord, isTvShowRecord, isTvSeasonRecord } from "../../../MediaRecord";
import { CommonLocalRecord, FileSystemMountConfig, FileSystemScanner, pathRootName, FileSystemScannerConfig, FileSystemScannerConfigNormalized, LocalRecord, MediaScanContent } from "./FileSystemScanner";
import { filter, map } from "data-async-iterators";
import { Settings } from "../../../MediaScrapers/Settings";
import { FileSystemSubtitlesRepository } from "./FileSystemSubtitlesRepository";
import { CacheOptions } from '../../../MediaScrapers/ScraperCache';
import * as fs from 'mz/fs';
import * as path from 'path';
import { MediaRecordFilter } from '../../../MediaRepositories/ScanConditions';
import { MediaSyncReportConfigurable, MediaSyncSnapshot, MediaSyncTask } from '../../../MediaSync';
import { LoggerInterface } from 'clui-logger';
import { DeepPartial } from '../../../UnicastServer';
import * as yaml from 'js-yaml'
import { LocalSettings, MovieLocalSettings, TvShowLocalSettings } from './LocalSettings';
import * as shorthash from 'shorthash';
import { spawn } from 'child_process';
import { retry } from '../../../ES2017/Retry';
import { interpolateMountCommand, mountCommandEnvironment, MountCommandVariables } from './MountCommand';

export class FileSystemRepository extends MediaRepository {
    config : FileSystemScannerConfigNormalized;

    settings : Settings;

    subtitles : FileSystemSubtitlesRepository;

    readonly indexable : boolean = true;

    readonly searchable : boolean = false;

    readonly ignoreUnreachableMedia : boolean = false;

    readonly virtualRepositories: IVirtualRepository[] | null = null;

    readonly virtualRepositoryPrefixes: string[] | null = null;

    constructor ( name : string, config : FileSystemScannerConfig ) {
        super();

        this.name = name;

        this.config = FileSystemRepository.normalizeConfig( config );

        this.ignoreUnreachableMedia = Boolean( config.ignoreUnreachableMedia );

        this.virtualRepositories = this.cacheVirtualRepositories();

        this.virtualRepositoryPrefixes = this.cacheVirtualRepositoryPrefixes();
    }

    protected convertMountToVirtualRepository ( mount: FileSystemMountConfig ) : IVirtualRepository {
        return {
            name: this.name + '/' + mount.name,
            displayName: mount.displayName ?? mount.name,
            state: VirtualRepositoryState.Unknown,
        };
    }

    protected cacheVirtualRepositories () : IVirtualRepository[] | null {
        if ( this.config.mounts != null ) {
            return this.config.mounts.map( mount => this.convertMountToVirtualRepository( mount ) );
        } else if ( this.config.enableDefaultMounts ) {
            const repositoryNames = new Set<string>();

            const virtualRepositories: IVirtualRepository[] = [];

            for ( let folder of this.config.folders ) {
                const mount = this.getFilePathMount( null, folder );

                const repo = this.convertMountToVirtualRepository( mount );

                if ( repositoryNames.has( repo.name ) ) {
                    virtualRepositories.push( repo );

                    repositoryNames.add( repo.name );
                }
            }

            return virtualRepositories;
        } else {
            return null;
        }
    }

    protected cacheVirtualRepositoryPrefixes () : string[] | null {
        if ( this.config.mounts != null ) {
            return this.config.mounts.map( mount => mount.path );
        } else if ( this.config.enableDefaultMounts ) {
            const repositoryNames = new Set<string>();

            const virtualRepositories: string[] = [];

            for ( let folder of this.config.folders ) {
                const mount = this.getFilePathMount( null, folder );

                if ( mount == null ) continue;

                virtualRepositories.push( mount.path );
            }

            return virtualRepositories;
        } else {
            return null;
        }
    }

    findVirtualRepositoryForPath ( filePath : string ) : IVirtualRepository | null {
        if ( this.virtualRepositories == null ) {
            return null;
        }

        const mount = this.getFilePathMount( this.config.mounts, filePath );

        if ( mount == null ) return;

        const name = this.name + '/' + mount.name;

        return this.virtualRepositories.find( repo => repo.name == name ) ?? null;
    }

    hasMediaKind ( kind: MediaKind ) : boolean {
        if ( this.config.content === MediaScanContent.Movies ) {
            return kind === MediaKind.Movie;
        } else if ( this.config.content === MediaScanContent.TvShows ) {
            return kind === MediaKind.TvShow
                || kind === MediaKind.TvSeason
                || kind === MediaKind.TvEpisode;
        } else {
            return false;
        }
    }

    listVirtualRepositories () : Promise<IVirtualRepository[] | null> {
        return Promise.resolve( this.virtualRepositories );
    }

    getFilePathMount ( mounts : FileSystemMountConfig[], file : string ) : FileSystemMountConfig | null {
        if ( mounts != null ) {
            const customMount = mounts.find( m => file.startsWith( m.path ) );

            if ( customMount ) {
                return customMount;
            }
        }

        if ( this.config.enableDefaultMounts ) {
            if ( file.startsWith( file[ 0 ] + ':\\' ) ) {
                const letter = file[0].toUpperCase();

                return {
                    name: 'drive-' + letter,
                    path: file.substr( 0, 3 ),
                    displayName: 'Drive ' + letter,
                };
            }
        }

        return null;
    }

    getRemoteMounts () : FileSystemMountConfig[] {
        return this.config.mounts?.filter( mount => mount.remote?.host ) ?? [];
    }

    isMountReachable ( mount : FileSystemMountConfig ) : Promise<boolean> {
        return fs.stat( mount.path ).then( () => true, () => false );
    }

    async isMediaReachable ( media : MediaRecord ) : Promise<boolean> {
        if ( !isPlayableRecord( media ) ) {
            return true;
        }

        const file = media.sources[ 0 ].id;

        const mount = this.getFilePathMount( this.config.mounts, file );

        if ( mount ) {
            return this.isMountReachable( mount );
        }

        return true;
    }

    protected getMediaMountConfig ( media : MediaRecord ) : FileSystemMountConfig | null {
        if ( !isPlayableRecord( media ) ) {
            return null;
        }

        const file = media.sources?.[ 0 ]?.id;

        if ( !file ) {
            return null;
        }

        return this.getFilePathMount( this.config.mounts, file );
    }

    async getMediaMount ( media : MediaRecord ) : Promise<MediaMountInfo | null> {
        const mount = this.getMediaMountConfig( media );

        if ( mount == null ) {
            return null;
        }

        return {
            name: mount.name,
            displayName: mount.displayName ?? mount.name,
            mountable: this.config.mountCommand != null,
        };
    }

    async mountMedia ( media : MediaRecord ) : Promise<boolean> {
        const mount = this.getMediaMountConfig( media );

        if ( mount == null || this.config.mountCommand == null ) {
            return false;
        }

        if ( !await this.runMountCommand( 'mount', this.config.mountCommand, mount ) ) {
            return false;
        }

        return this.waitForMountedMedia( media, mount );
    }

    /**
     * Checks every few seconds if both the mount and the media file are accessible.
     * Resolves to false, logging an error, if that does not happen in time.
     */
    protected async waitForMountedMedia ( media : MediaRecord, mount : FileSystemMountConfig ) : Promise<boolean> {
        if ( !isPlayableRecord( media ) ) {
            return true;
        }

        const timeout = this.config.mountWaitTimeout ?? 30000;

        return await retry( async () => {
            if ( !await this.isMediaReachable( media ) ) {
                throw new Error( `"${ mount.path }" is not reachable.` );
            }

            await fs.stat( media.sources[0].id );

            return true;
        }, 3000, timeout, /* maxDelay: */ 0, /* multiplier: */ 1 ).catch(error => {
            this.server.logger.error( `repositories/${ this.name }/mount`, `Mounted "${ mount.name }" (${ mount.path }), but the media did not become accessible: ${ error.message }` );

            return false;
        } );
    }

    async unmountMedia ( media : MediaRecord ) : Promise<boolean> {
        const mount = this.getMediaMountConfig( media );

        if ( mount == null || this.config.unmountCommand == null ) {
            return false;
        }

        return this.runMountCommand( 'unmount', this.config.unmountCommand, mount );
    }

    /**
     * Runs a mount/unmount command for the given mount, always on the local
     * machine. Resolves to true only when the command exits with code zero,
     * logging an error otherwise. Concurrency should be handled by the called commands.
     */
    protected runMountCommand ( action : 'mount' | 'unmount', command : string | string[], mount : FileSystemMountConfig ) : Promise<boolean> {
        const logKey = `repositories/${ this.name }/${ action }`;

        const variables : MountCommandVariables = {
            name: mount.name,
            path: mount.path,
            displayName: mount.displayName ?? mount.name,
            repository: this.name,
        };

        const env = { ...process.env, ...mountCommandEnvironment( variables ) };

        const timeout = this.config.mountTimeout ?? 30000;

        const commandLabel = typeof command === 'string' ? command : JSON.stringify( command );

        return new Promise<boolean>( resolve => {
            let settled = false;

            const fail = ( reason : string ) => {
                if ( settled ) return;

                settled = true;

                this.server.logger.error( logKey, `Failed to ${ action } "${ mount.name }" (${ mount.path }) with command ${ commandLabel }: ${ reason }` );

                resolve( false );
            };

            let child;

            try {
                if ( typeof command === 'string' ) {
                    child = spawn( command, { shell: true, env, stdio: [ 'ignore', 'pipe', 'pipe' ] } );
                } else {
                    const [ file, ...args ] = interpolateMountCommand( command, variables );

                    if ( !file ) {
                        return fail( 'the command is empty.' );
                    }

                    child = spawn( file, args, { env, stdio: [ 'ignore', 'pipe', 'pipe' ] } );
                }
            } catch ( error ) {
                return fail( error.message );
            }

            let output = '';

            const collect = ( chunk : Buffer ) => {
                // Keep only the tail, in case the command is very chatty
                output = ( output + chunk.toString( 'utf8' ) ).slice( -4000 );
            };

            child.stdout.on( 'data', collect );
            child.stderr.on( 'data', collect );

            let timedOut = false;

            const timer = setTimeout( () => {
                timedOut = true;

                child.kill( 'SIGKILL' );
            }, timeout );

            child.on( 'error', error => {
                clearTimeout( timer );

                fail( error.message );
            } );

            child.on( 'close', ( code, signal ) => {
                clearTimeout( timer );

                if ( code === 0 && !timedOut ) {
                    if ( !settled ) {
                        settled = true;

                        this.server.logger.info( logKey, `Ran the ${ action } command for "${ mount.name }" (${ mount.path }).` );

                        resolve( true );
                    }

                    return;
                }

                const status = timedOut
                    ? `timed out after ${ timeout }ms`
                    : ( code != null ? `exited with code ${ code }` : `killed by signal ${ signal }` );

                fail( output.trim() ? `${ status }\n${ output.trim() }` : status );
            } );
        } );
    }

    // TODO How about shows and seasons? They have an internal id but no sources
    public getUniqueId ( record : PlayableMediaRecord ) : string | null {
        if ( record.sources.length && record.sources[ 0 ].id ) {
            return this.server.hash( record.sources[ 0 ].id );
        }

        return null;
    }

    public getRealFilePath ( record: PlayableMediaRecord ) : Promise<string> {
        const ids = record?.sources?.map( source => source.id )?.filter( id => id != null ) ?? [];

        return Promise.resolve( ids[ 0 ] ?? null );
    }

    onEntityInit () {
        this.subtitles = new FileSystemSubtitlesRepository( this.server );

        this.settings = new Settings( this.server.storage.getPath( `settings/repositories/${ this.name }.json` ) );

        this.server.onStart.subscribe( () => this.settings.load() );
    }

    scan<T extends MediaRecord>( filterKind : MediaKind[] = null, snapshot : MediaSyncSnapshot, refreshConditions : MediaRecordFilter[] = [], cache : CacheOptions = {}, reporter : MediaSyncTask | LoggerInterface = null ) : AsyncIterable<T> {
        const scanner = new FileSystemScanner( this.server, this.config, this.settings, reporter );

        scanner.snapshot = snapshot;

        scanner.refreshConditions.set( refreshConditions );

        let records = scanner.scan( cache ) as AsyncIterable<T>;

        if ( filterKind ) {
            records = filter( records, record => filterKind.includes( record.kind ) );
        }

        records = map( records, record => this.placePreferredMediaArt( record ) as T );

        records = map( records, record => this.placeRepositoryPaths( record ) as T );

        return records;
    }

    scanLocal<T extends CommonLocalRecord = LocalRecord> ( filterKind : MediaKind[] = null ) : AsyncIterable<T> {
        const scanner = new FileSystemScanner( this.server, this.config, this.settings, null );

        let records = scanner.scanLocal();

        if ( filterKind ) {
            records = filter( records, record => filterKind.includes( record.kind ) );
        }

        return records as AsyncIterable<any>;
    }

    search<T extends MediaRecord> ( query : string ) : Promise<T[]> {
        throw new Error("Method not implemented.");
    }

    placePreferredMediaArt ( record : MediaRecord ) : MediaRecord {
        record = { ...record, art: { ...record.art } } as MediaRecord;

        record.art.poster = this.getPreferredMediaArt( record.kind, record.id, 'poster' ) || record.art.poster;
        record.art.thumbnail = this.getPreferredMediaArt( record.kind, record.id, 'thumbnail' ) || record.art.thumbnail;
        record.art.banner = this.getPreferredMediaArt( record.kind, record.id, 'banner' ) || record.art.banner;
        record.art.background = this.getPreferredMediaArt( record.kind, record.id, 'background' ) || record.art.background;

        return record;
    }

    placeRepositoryPaths ( record : MediaRecord ) : MediaRecord {
        if ( isMovieRecord( record ) || isTvEpisodeRecord( record ) ) {
            record = {
                ...record,
                repositoryPaths: this.getRepositoryPaths( record )
            };
        }

        return record;
    }

    getRepositoryPaths(record: MediaRecord) {
        if ( isMovieRecord( record ) || isTvEpisodeRecord( record ) ) {
            const file = record.sources[ 0 ].id;

            const repository = this.findVirtualRepositoryForPath( file );

            if ( repository != null ) {
                return [ repository.name ];
            }
        }

        return [];
    }

    setPreferredMediaArt ( kind : MediaKind, id : string, key : string, url : string ) {
        this.settings.set( [ 'art', kind, id, key ], url );
    }

    getPreferredMediaArt ( kind : MediaKind, id : string, key : string ) : string {
        return this.settings.get<string>( [ 'art', kind, id, key ], null );
    }

    setPreferredMedia ( kind : MediaKind, matchedId : string, preferredId : string ) {
        this.settings.set( [ 'associations', kind, matchedId ], preferredId );
    }

    getPreferredMedia ( kind : MediaKind, matchedId : string ) : string {
        return this.settings.get<string>( [ 'associations', kind, matchedId ] );
    }

    protected async getEpisodesShowFolders ( episodes : TvEpisodeMediaRecord[] ): Promise<string[]> {
        var folders = new Set<string>();

        const episodePathsList = await Promise.all(
            episodes.map( episode => this.getRealFilePath( episode ) )
        );

        for ( const episodePath of episodePathsList ) {
            const seasonPath = path.dirname( episodePath )

            const showFolder = path.dirname( seasonPath );

            if ( !folders.has( showFolder ) ) {
                folders.add( showFolder );
            }
        }

        return Array.from( folders );
    }

    async getCustomizationPaths ( record : MediaRecord ) : Promise<string[]> {
        if ( isMovieRecord( record ) ) {
            const moviePath = await this.getRealFilePath( record );

            return [ path.join( path.dirname( moviePath ), 'media.yaml' ) ];
        } else if ( isTvShowRecord( record ) ) {
            const episodes = await this.server.media.getEpisodes( record.id );

            const showFolders = await this.getEpisodesShowFolders( episodes )

            return showFolders.map( showPath => path.join( showPath, 'media.yaml' ) );
        } else if ( isTvSeasonRecord( record ) ) {
            const episodes = await this.server.media.getSeasonEpisodes( record.id );

            const showFolders = await this.getEpisodesShowFolders( episodes )

            return showFolders.map( showPath => path.join( showPath, 'media.yaml' ) );
        } else if ( isTvEpisodeRecord( record ) ) {
            const episodePath = await this.getRealFilePath( record );

            const seasonPath = path.dirname( episodePath );

            const showPath = path.dirname( seasonPath );

            return [ path.join( showPath, 'media.yaml' ) ];
        }
    }

    async getExistingCustomizationPaths ( record : MediaRecord ) : Promise<string[]> {
        const allPossiblePaths = await this.getCustomizationPaths( record );

        const existingPaths: string[] = [];

        // TODO Parallelize
        for ( const path of allPossiblePaths ) {
            if ( await fs.exists( path ) ) {
                existingPaths.push( path );
            }
        }

        return existingPaths;
    }

    public async getCustomization<R extends MediaRecord> ( record : R ) : Promise<DeepPartial<R>> {
        const paths = await this.getExistingCustomizationPaths( record );

        const fileContents = await Promise.all( paths.map( filePath => fs.readFile( filePath, { encoding: 'utf-8' } ) ) );

        const settingsObjects = fileContents.map( string => yaml.load( string ) );

        return LocalSettings.getMergedCustomization( record, settingsObjects, paths );
    }

    public async saveCustomization<R extends MediaRecord> ( record : R, customization : DeepPartial<R> ) : Promise<void> {
        const pathsList = await this.getCustomizationPaths( record );

        const existingSettingsList = await Promise.all( pathsList.map(
            filePath => LocalSettings.read( filePath ),
        ) );

        for ( const [ index, settings ] of existingSettingsList.entries() ) {
            existingSettingsList[index] = LocalSettings.setLocalSettingsCustomization(
                record,
                settings || {},
                customization,
                pathsList[ index ],
                false
            );
        }

        await Promise.all( pathsList.map(
            ( filePath, index ) => LocalSettings.write( filePath, existingSettingsList[ index ] )
        ) );
    }

    /**
     * Find the folder that holds the `media.yaml` file for the movie or show
     * that a sync report refers to. Only movie and show reports (errors or
     * creates) that belong to this repository can be resolved.
     */
    protected async resolveOverrideFolder ( report : MediaSyncReportConfigurable ) : Promise<{ kind : MediaKind, folder : string } | null> {
        if ( report == null ) {
            return null;
        }

        const kind = this.getOverrideKind();

        if ( kind == null ) {
            return null;
        }

        if ( report.type === 'create' ) {
            if ( report.userConfig?.repository !== this.name || report.record?.kind !== kind ) {
                return null;
            }

            if ( isMovieRecord( report.record ) ) {
                const file = report.record.sources?.[ 0 ]?.id;

                return file ? { kind, folder: path.dirname( file ) } : null;
            }

            if ( isTvShowRecord( report.record ) ) {
                const folder = await this.findShowFolderById( report.record.id );

                return folder ? { kind, folder } : null;
            }

            return null;
        }

        if ( report.type === 'error' ) {
            if ( report.kind !== kind || !report.file || path.isAbsolute( report.file ) ) {
                return null;
            }

            for ( const folder of this.config.folders ?? [] ) {
                const fullPath = path.join( folder, report.file );

                if ( !await fs.exists( fullPath ) ) {
                    continue;
                }

                if ( kind === MediaKind.Movie ) {
                    return { kind, folder: path.dirname( fullPath ) };
                } else {
                    return { kind, folder: path.join( folder, pathRootName( report.file ) ) };
                }
            }
        }

        return null;
    }

    protected getOverrideKind () : MediaKind | null {
        if ( this.config.content === MediaScanContent.Movies ) {
            return MediaKind.Movie;
        } else if ( this.config.content === MediaScanContent.TvShows ) {
            return MediaKind.TvShow;
        }

        return null;
    }

    /**
     * The scanner sets each show's id to `shorthash.unique( showName )`, where
     * `showName` is either the `show.name` in the folder's `media.yaml` or the
     * folder name itself. Find the folder whose name hashes to the given id.
     */
    protected async findShowFolderById ( id : string ) : Promise<string | null> {
        for ( const folder of this.config.folders ?? [] ) {
            let entries : string[];

            try {
                entries = await fs.readdir( folder );
            } catch {
                continue;
            }

            for ( const entry of entries ) {
                const showFolder = path.join( folder, entry );

                if ( shorthash.unique( entry ) === id ) {
                    return showFolder;
                }

                const settings = await LocalSettings.read<TvShowLocalSettings>( path.join( showFolder, 'media.yaml' ) );

                if ( settings?.show?.name && shorthash.unique( settings.show.name ) === id ) {
                    return showFolder;
                }
            }
        }

        return null;
    }

    public async canOverrideMatch ( report : MediaSyncReportConfigurable ) : Promise<MatchOverrideTarget | null> {
        const resolved = await this.resolveOverrideFolder( report );

        if ( resolved == null ) {
            return null;
        }

        return { kind: resolved.kind, scraper: this.config.scrapper };
    }

    public async overrideMatch ( report : MediaSyncReportConfigurable, id : string ) : Promise<MatchOverrideResult> {
        if ( id == null || id === '' ) {
            throw new Error( `No media id provided to override the match.` );
        }

        const resolved = await this.resolveOverrideFolder( report );

        if ( resolved == null ) {
            throw new Error( `Cannot override the match of this report in repository "${ this.name }".` );
        }

        const scraper = this.server.scrapers.get( this.config.scrapper );

        if ( scraper == null ) {
            throw new Error( `Could not find scraper "${ this.config.scrapper }".` );
        }

        const yamlPath = path.join( resolved.folder, 'media.yaml' );

        if ( resolved.kind === MediaKind.Movie ) {
            const record = await scraper.getMovie( id );

            if ( record == null ) {
                throw new Error( `Could not find movie "${ id }" in scraper "${ scraper.name }".` );
            }

            const existing = await LocalSettings.read<MovieLocalSettings>( yamlPath ) || {};

            const { id: _id, name: _name, year: _year, ...rest } = existing as MovieLocalSettings;

            let contents = `# Movie\nid: ${ yaml.dump( id ).trim() }\n# name: ${ record.title }\n# year: ${ record.year }\n`;

            if ( Object.keys( rest ).length > 0 ) {
                contents += yaml.dump( rest, { indent: 4 } );
            }

            await fs.writeFile( yamlPath, contents, { encoding: 'utf-8' } );

            return { path: yamlPath, record };
        } else {
            const record = await scraper.getTvShow( id );

            if ( record == null ) {
                throw new Error( `Could not find show "${ id }" in scraper "${ scraper.name }".` );
            }

            const existing = await LocalSettings.read<TvShowLocalSettings & { scraper ?: string }>( yamlPath ) || {};

            const settings = {
                scraper: scraper.name,
                ...existing,
                show: {
                    ...existing.show,
                    id,
                    title: record.title,
                    year: record.year,
                },
            };

            const contents = `# Show\n` + yaml.dump( settings, { indent: 4 } );

            await fs.writeFile( yamlPath, contents, { encoding: 'utf-8' } );

            return { path: yamlPath, record };
        }
    }

    public static normalizeConfig ( config : FileSystemScannerConfig ) : FileSystemScannerConfigNormalized {
        const normalized : FileSystemScannerConfigNormalized = {
            ...config,
            ignoreUnreachableMedia: Boolean( config.ignoreUnreachableMedia ?? false ),
            folders: config.folders?.slice(),
            exclude: config.exclude?.slice(),
            mounts: []
        };

        if ( config.mounts instanceof Array ) {
            normalized.mounts = config.mounts.map( mount => {
                if ( typeof mount === 'string' ) {
                    return {
                        name: 'drive-' + mount,
                        path: mount,
                        displayName: 'Drive ' + mount,
                    };
                }

                return mount;
            } );
        }

        return normalized;
    }

    toJSON () : any {
        const json = super.toJSON();

        delete json.settings;

        return json;
    }
}
