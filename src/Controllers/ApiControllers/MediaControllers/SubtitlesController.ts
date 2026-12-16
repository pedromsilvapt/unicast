import { BaseController, BinaryResponse, EmptyResponse, FileInfo, Route } from "../../BaseController";
import { Request, Response } from "restify";
import { ISubtitle } from "../../../Subtitles/Providers/ISubtitlesProvider";
import { ILocalSubtitle } from "../../../Subtitles/SubtitlesManager";
import { MpvController } from "../../../Subtitles/Validate/MPV/Controller";
import { MediaKind, PlayableMediaRecord, TvEpisodeMediaRecord, isPlayableRecord, MediaRecord, isMovieRecord, isTvShowRecord, isTvSeasonRecord } from "../../../MediaRecord";
import { MediaStreamType } from "../../../MediaProviders/MediaStreams/MediaStream";
import { FileSystemVideoMediaStream } from '../../../Extensions/MediaProviders/FileSystem/MediaStreams/FileSystemVideoStream';
import { Semaphore } from "data-semaphore";
import * as sortBy from 'sort-by';
import { InvalidArgumentError, NotFoundError } from "restify-errors";
import { measure } from '../../../Diagnostics';
import { ManagerSearchOptions } from '../../../Subtitles/ProvidersManager';
import { MediaTools } from '../../../MediaTools';
import { collect, groupingBy } from 'data-collectors';
import { ExternalSynchronizeCommand } from '../../../Subtitles/Validate/ExternalSynchronize';
import { isMountRequested } from '../PlayerController';

export class SubtitlesController extends BaseController {
    protected validateSemaphore : Semaphore = new Semaphore( 1 );

    protected getRequestLanguages ( req : Request ) : string[] {
        let langs = req.query.langs;

        if ( typeof langs === 'string' ) {
            return [ langs ];
        }

        return langs;
    }

    protected getRequestAdditional ( req : Request ) : string[] {
        let additional = req.query.additional;

        if ( typeof additional === 'string' ) {
            return [ additional ];
        }

        if ( additional instanceof Array ) {
            return additional;
        }

        return [];
    }

    protected getRequestOptions ( req : Request ) : ManagerSearchOptions {
        const options: ManagerSearchOptions = {
            langs: this.getRequestLanguages( req ),
        };

        if ( typeof req.query.episodeOffset === 'number' || typeof req.query.episodeOffset === 'string' ) {
            options.episodeOffset = +req.query.episodeOffset;
        }

        if ( typeof req.query.seasonOffset === 'number' || typeof req.query.seasonOffset === 'string' ) {
            options.seasonOffset = req.query.seasonOffset;
        }

        return options;
    }

    @Route( 'get', '/:kind/:id/local' )
    async listLocal ( req : Request, res : Response ) : Promise<IGroupedLocalSubtitle[] | ILocalSubtitle[]> {
        const media = await this.server.media.get( req.params.kind, req.params.id );

        // Asks for the storage to be mounted when it is offline. Once the first
        // media mounts it, the others sharing that storage are already online
        const mount = isMountRequested( req );

        const results: IGroupedLocalSubtitle[] = [];

        for ( const playableMedia of await this.getSubtitleMediaGroups( media ) ) {
            results.push( { media: playableMedia, subtitles: await this.server.subtitles.list( playableMedia, mount ) } );
        }

        if ( req.query.grouped?.toLowerCase() === 'true' || req.query.grouped == '1' ) {
            return results;
        } else {
            return results.reduce( ( array, group ) => array.concat( group.subtitles ), [] as ILocalSubtitle[] );
        }
    }

    protected async listRemotePredict ( episode : TvEpisodeMediaRecord, options : ManagerSearchOptions = {} ) {
        const season = await this.server.database.tables.seasons.get( episode.tvSeasonId );

        const episodes = await this.server.media.getEpisodes( season.tvShowId );

        episodes.sort( sortBy( 'seasonNumber', 'number' ) );

        const index = episodes.findIndex( ep => ep.id === episode.id );

        if ( index + 1 < episodes.length ) {
            await this.server.subtitles.providers.search( episodes[ index + 1 ], options );
        }
    }

    @Route( 'get', '/:kind/:id/remote' )
    async listRemote ( req : Request, res : Response ) : Promise<ISubtitle[]> {
        const options = this.getRequestOptions( req );

        const media = await this.server.media.get( req.params.kind as MediaKind, req.params.id );

        if ( !isPlayableRecord( media ) ) {
            throw new InvalidArgumentError( `Invalid media type ${ media.kind }.` );
        }

        const result = await measure( this.server.logger, 'subtitles/search',
            () => this.server.subtitles.providers.search( media, options )
        );

        // When searching for subtitles for an episode, try to predict the next episode we might search
        // (right now just means the next episode number) and start searching so that the results get cached
        // and when the user actually searches for them, the results come faster
        if ( media.kind === MediaKind.TvEpisode ) {
            this.listRemotePredict( media as TvEpisodeMediaRecord, options )
                .catch( err => this.server.onError.notify( err ) );
        }

        return result;
    }

    @Route( 'post', '/:kind/:id/local/:sub/rename' )
    async rename ( req : Request, res : Response ) : Promise<ILocalSubtitle> {
        const media = await this.server.media.get( req.params.kind as MediaKind, req.params.id );

        if ( !isPlayableRecord( media ) ) {
            throw new InvalidArgumentError( `Invalid media type ${ media.kind }.` );
        }

        const subtitles = await this.server.subtitles.get( media, req.params.sub );

        if ( !subtitles ) {
            throw new NotFoundError( 'Requested subtitle was not found.' );
        }

        if ( typeof req.body.releaseName !== 'string' ) {
            throw new InvalidArgumentError( `Expected body releaseName to be string, got "${ typeof req.body.releaseName }"` );
        }

        return await this.server.subtitles.rename( media, subtitles, req.body.releaseName );
    }

    @Route( 'post', '/:kind/:id/local/:sub/duplicate' )
    async duplicate ( req : Request, res : Response ) : Promise<ILocalSubtitle[]> {
        const media = await this.server.media.get( req.params.kind as MediaKind, req.params.id );

        if ( !isPlayableRecord( media ) ) {
            throw new InvalidArgumentError( `Invalid media type ${ media.kind }.` );
        }

        const subtitle = await this.server.subtitles.get( media, req.params.sub );

        if ( !subtitle ) {
            throw new NotFoundError( 'Requested subtitle was not found.' );
        }

        await this.server.subtitles.duplicate( media, subtitle );

        this.server.providers.forget( media.sources );

        return this.server.subtitles.list( media );
    }

    protected async synchronizeSubtitle ( req : Request, mode : 'local' | 'remote', media : PlayableMediaRecord, subtitleFile : ILocalSubtitle, additionalSubtitles: ILocalSubtitle[], command: string ) : Promise<string> {
        const streams = await this.server.media.getStreams( media, { writeCache: false } );

        const video = streams.find( stream => stream.type === MediaStreamType.Video ) as FileSystemVideoMediaStream;

        const allConfigs = this.server.config.get<ExternalSynchronizeCommand[]>( 'subtitles.synchronize', [] );

        const config = allConfigs.find( config => config.name === command );

        if ( config != null ) {
            const videoUrl = this.server.streams.getUrlFor( media.kind, media.id, video.id, video.filename );

            // The trailing filename segment is display-only, and is ignored by the download routes.
            // Local subtitles store the format with a leading dot (from `path.extname`), remote ones don't
            const subtitleUrl = ( mode : string, sub : ILocalSubtitle ) =>
                `/media/subtitles/${media.kind}/${media.id}/${mode}/${sub.id}/${encodeURIComponent( `${sub.releaseName}.${sub.format.replace( /^\./, '' )}` )}`;

            const context: Record<string, string | string[]> = {
                basePath: this.server.getMatchingUrl( req, '/api' ),
                video: videoUrl,
                subtitle: subtitleUrl( mode, subtitleFile ),
                additionalSubtitles: additionalSubtitles.map( subtitle => subtitleUrl( 'local', subtitle ) ),
            };

            let uri = config.uri;

            for ( const key of Object.keys( context ) ) {
                let contextValue = context[ key ];
                if ( typeof contextValue == 'string' ) {
                    // Replace the token {subtitle} with the encoded URI to get that subtitle file
                    uri = uri.replace( '{' + key + '}', encodeURIComponent( contextValue ) );
                } else if ( contextValue instanceof Array ) {
                    for ( let i = 0; i < contextValue.length; i++ ) {
                        // Replace the token {additionalSubtitles[0]} with the encoded URI to get that subtitle file
                        uri = uri.replace( '{' + key + '[' + i + ']}', encodeURIComponent( contextValue[ i ] ) );
                    }
                }
            }

            return uri;
        } else {
            const expectedModes = allConfigs.map( config => config.name );

            throw new InvalidArgumentError( `Invalid mode, expected ${ expectedModes.join( ', ' ) }, got "${command}"` );
        }
    }

    @Route( 'get', '/synchronize' )
    async listSynchronizeActions ( req : Request, res : Response ) : Promise<ISynchronizeAction[]> {
        const allConfigs = this.server.config.get<ExternalSynchronizeCommand[]>( 'subtitles.synchronize', [] );

        return allConfigs.map( config => {
            let additionalSubtitlesCount = 0;

            for ( const match of ( config.uri ?? '' ).matchAll( /\{additionalSubtitles\[(\d+)\]\}/g ) ) {
                additionalSubtitlesCount = Math.max( additionalSubtitlesCount, +match[ 1 ] + 1 );
            }

            return {
                name: config.name,
                label: config.label ?? config.name,
                icon: config.icon ?? 'clock-o',
                primary: config.primary ?? false,
                additionalSubtitlesCount,
            };
        } );
    }

    /**
     * Returns the list of additional subtitles to use as references when synchronizing. If the request
     * specifies them (through the `additional` query parameter), those are used in the order given.
     * Otherwise, all local subtitles except the one being synchronized are returned.
     */
    protected async resolveAdditionalSubtitles ( req : Request, media : PlayableMediaRecord, subtitleId : string ) : Promise<ILocalSubtitle[]> {
        const additionalIds = this.getRequestAdditional( req );

        const additionalSubtitles: ILocalSubtitle[] = [];

        for ( const id of additionalIds ) {
            const additionalSub = await this.server.subtitles.get( media, id );

            if ( !additionalSub ) {
                throw new NotFoundError( `Requested additional subtitle "${ id }" was not found.` );
            }

            additionalSubtitles.push( additionalSub );
        }

        return additionalSubtitles;
    }

    @Route( 'get', '/:kind/:id/local/:sub/synchronize/:command' )
    async synchronizeLocal ( req : Request, res : Response ) {
        const media = await this.server.media.get( req.params.kind, req.params.id ) as PlayableMediaRecord;

        const subtitle = await this.server.subtitles.get( media, req.params.sub );

        const command = req.params.command as string;

        if ( !subtitle ) {
            throw new NotFoundError( 'Requested subtitle was not found.' );
        }

        const additionalSubtitles = await this.resolveAdditionalSubtitles( req, media, subtitle.id );

        const uri = await this.synchronizeSubtitle( req, 'local', media, subtitle, additionalSubtitles, command );

        this.logger.warn(uri);

        return {
            uri: uri
        };
    }

    @Route( 'get', '/:kind/:id/remote/:sub/synchronize/:command' )
    async synchronizeRemote ( req : Request, res : Response ) {
        const media = await this.server.media.get( req.params.kind, req.params.id ) as PlayableMediaRecord;

        const subtitles = await this.server.subtitles.providers.search( media, this.getRequestOptions( req ) );

        const subtitle = subtitles.find( sub => sub.id === req.params.sub );

        const command = req.params.command as string;

        if ( !subtitle ) {
            throw new NotFoundError( 'Requested subtitle was not found.' );
        }

        const additionalSubtitles = await this.resolveAdditionalSubtitles( req, media, subtitle.id );

        const uri = await this.synchronizeSubtitle( req, 'remote', media, subtitle, additionalSubtitles, command );

        this.logger.warn(uri);

        return {
            uri: uri
        };
    }

    /**
     * Launches an MPV player, to display a random selection of 3 subtitle lines,
     * distributed across the duration of the video, to validate
     * if they are synchronized with the video
     *
     * @deprecated The `synchronize` methods now support a `validate` command too that works even
     *             when the server is not running on the machine where the Web page is open
     * @param media
     * @param subtitleFile
     * @returns
     */
    protected async validateSubtitle ( media : PlayableMediaRecord, subtitleFile : string ) {
        const streams = await this.server.media.getStreams( media, { writeCache: false } );

        const video = streams.find( stream => stream.type === MediaStreamType.Video ) as FileSystemVideoMediaStream;

        const release = await this.validateSemaphore.acquire();

        try {
            const player = new MpvController( this.server );

            await player.play( video.file, subtitleFile );
        } finally {
            release();
        }

        return { success: true };
    }

    @Route( 'get', '/:kind/:id/local/:sub/validate' )
    async validateLocal ( req : Request, res : Response ) {
        const media = await this.server.media.get( req.params.kind, req.params.id ) as PlayableMediaRecord;

        const subtitles = await this.server.subtitles.list( media );

        const subtitle = subtitles.find( sub => sub.id === req.params.sub );

        if ( !subtitle ) {
            throw new NotFoundError( 'Requested subtitle was not found.' );
        }

        const file = await this.server.storage.getRandomFile( 'validate-local-', 'srt', 'temp/subtitles' );

        await this.server.subtitles.storeLocalToFile( media, subtitle, file );

        await this.validateSubtitle( media, file );
    }

    @Route( 'get', '/:kind/:id/remote/:sub/validate' )
    async validateRemote ( req : Request, res : Response ) {
        const media = await this.server.media.get( req.params.kind, req.params.id ) as PlayableMediaRecord;

        const subtitles = await this.server.subtitles.providers.search( media, this.getRequestOptions( req ) );

        const subtitle = subtitles.find( sub => sub.id === req.params.sub );

        if ( !subtitle ) {
            throw new NotFoundError( 'Requested subtitle was not found.' );
        }

        const file = await this.server.storage.getRandomFile( 'validate-remote-', '.srt', 'temp/subtitles' );

        await this.server.subtitles.storeRemoteToFile( subtitle, file )

        await this.validateSubtitle( media, file );
    }

    @Route( 'post', '/:kind/:id' )
    async save ( req : Request ) : Promise<IGroupedLocalSubtitle[] | ILocalSubtitle[]> {
        const media = await this.server.media.get<MediaRecord>( req.params.kind, req.params.id );

        const body = typeof req.body === 'string' ? JSON.parse( req.body ) : req.body;

        const subtitles : ISubtitle[] = body.subtitles;

        const results: IGroupedLocalSubtitle[] = [];

        for ( const [ playableMedia, playableMediaSubtitles ] of await this.getGroupedMediaSubtitles( media, subtitles ) ) {
            for ( const subtitle of playableMediaSubtitles ) {
                await this.server.subtitles.store( playableMedia, subtitle );
            }

            this.server.providers.forget( playableMedia.sources );

            results.push( { media: playableMedia, subtitles: await this.server.subtitles.list( playableMedia ) } );
        }

        const grouped : boolean | string = req.query.grouped ?? req.body.grouped ?? 'false';

        if ( grouped == true || (typeof grouped === 'string' && grouped.toLowerCase() === 'true') || grouped == '1' ) {
            return results;
        } else {
            return results.reduce( ( array, group ) => array.concat( group.subtitles ), [] as ILocalSubtitle[] );
        }
    }

    @Route( [ 'get', 'head' ], '/:kind/:id/local/:sub', BinaryResponse )
    @Route( [ 'get', 'head' ], '/:kind/:id/local/:sub/:filename', BinaryResponse )
    async downloadLocal ( req : Request ) : Promise<FileInfo> {
        const media = await this.server.media.get( req.params.kind, req.params.id ) as PlayableMediaRecord;

        const subtitles = await this.server.subtitles.list( media );

        const subtitle = subtitles.find( sub => sub.id === req.params.sub );

        if ( !subtitle ) {
            throw new NotFoundError( 'Requested subtitle was not found.' );
        }

        return {
            data: await this.server.subtitles.read( media, subtitle )
        };
    }

    @Route( 'put', '/:kind/:id/local/:sub' )
    @Route( 'put', '/:kind/:id/local/:sub/:filename' )
    async uploadLocal ( req : Request ) : Promise<void> {
        const media = await this.server.media.get( req.params.kind, req.params.id ) as PlayableMediaRecord;

        const subtitles = await this.server.subtitles.list( media );

        const subtitle = subtitles.find( sub => sub.id === req.params.sub );

        if ( !subtitle ) {
            throw new NotFoundError( 'Requested subtitle was not found.' );
        }

        await this.server.subtitles.update( media, subtitle, req );
    }

    @Route( 'get', '/:kind/:id/remote/:sub', BinaryResponse )
    @Route( 'get', '/:kind/:id/remote/:sub/:filename', BinaryResponse )
    async downloadRemote ( req : Request ) : Promise<FileInfo> {
        const media = await this.server.media.get( req.params.kind, req.params.id ) as PlayableMediaRecord;

        const subtitles = await this.server.subtitles.providers.search( media, this.getRequestOptions( req ) );

        const subtitle = subtitles.find( sub => sub.id === req.params.sub );

        if ( !subtitle ) {
            throw new NotFoundError( 'Requested subtitle was not found.' );
        }

        return {
            data: await await this.server.subtitles.providers.download( subtitle )
        };
    }

    @Route( 'put', '/:kind/:id/remote/:sub', EmptyResponse )
    @Route( 'put', '/:kind/:id/remote/:sub/:filename', EmptyResponse )
    async uploadRemote ( req : Request, res : Response ) : Promise<void> {
        const media = await this.server.media.get( req.params.kind, req.params.id ) as PlayableMediaRecord;

        const subtitles = await this.server.subtitles.providers.search( media, this.getRequestOptions( req ) );

        const subtitle = subtitles.find( sub => sub.id === req.params.sub );

        if ( !subtitle ) {
            throw new NotFoundError( 'Requested subtitle was not found.' );
        }

        const storedSubtitle = await this.server.subtitles.store( media, subtitle, req );

        const storedUrl = this.server.getMatchingUrl( req, `/api/media/subtitles/${media.kind}/${media.id}/local/${storedSubtitle.id}` );

        // 303 should be used after POST/PUT requests to indicate the new URL of the uploaded resource
        // https://developer.mozilla.org/en-US/docs/Web/HTTP/Redirections#temporary_redirections
        res.header('Location', storedUrl);
        res.status(303);
    }

    @Route( 'del', '/:kind/:id/local/:sub' )
    @Route( 'del', '/:kind/:id/local/:sub/:filename' )
    async delete ( req : Request ) : Promise<ILocalSubtitle[]> {
        const media = await this.server.media.get<PlayableMediaRecord>( req.params.kind, req.params.id );

        const subtitle = await this.server.subtitles.get( media, req.params.sub );

        await this.server.subtitles.delete( media, subtitle );

        this.server.providers.forget( media.sources );

        return this.server.subtitles.list( media );
    }

    protected async getSubtitleMediaGroups ( media : MediaRecord ) : Promise<PlayableMediaRecord[]> {
        if ( isTvShowRecord( media ) ) {
            return await this.server.media.getEpisodes( media.id );
        } else if ( isTvSeasonRecord( media ) ) {
            return await this.server.media.getSeasonEpisodes( media.id );
        } else if ( isPlayableRecord( media ) ) {
            return [ media ];
        } else {
            return [];
        }
    }

    protected async getGroupedMediaSubtitles ( media : MediaRecord, subtitles : ISubtitle[] ) : Promise<Map<PlayableMediaRecord, ISubtitle[]>> {
        const result = new Map<PlayableMediaRecord, ISubtitle[]>();

        if ( isTvShowRecord( media ) ) {
            const allEpisodes = await this.server.media.getEpisodes( media.id );

            this.groupEpisodesSubtitles( result, allEpisodes, subtitles );
        } else if ( isTvSeasonRecord( media ) ) {
            const allEpisodes = await this.server.media.getSeasonEpisodes( media.id );

            this.groupEpisodesSubtitles( result, allEpisodes, subtitles );
        } else if ( isPlayableRecord( media ) ) {
            result.set( media, subtitles );
        }

        return result;
    }

    protected groupEpisodesSubtitles (
        result : Map<PlayableMediaRecord, ISubtitle[]>,
        episodes : TvEpisodeMediaRecord[],
        subtitles : ISubtitle[],
        seasonOffset : number = 0,
        episodeOffset : number = 0,
    ) {
        const subtitlesGrouped: Map<number, Map<number, ISubtitle[]>>  = collect( subtitles,
            groupingBy( sub => this.getSubtitleReleaseSeason( sub, seasonOffset ),
                groupingBy( sub => this.getSubtitleReleaseEpisode( sub, episodeOffset ) ) )
        );

        for ( const episode of episodes ) {
            const episodeSubtitles : ISubtitle[] | null = subtitlesGrouped
                .get( episode.seasonNumber )
                ?.get( episode.number );

            result.set( episode, episodeSubtitles ?? [] );
        }
    }

    protected getSubtitleReleaseSeason ( subtitle : ISubtitle, seasonOffset : number = 0 ) : number {
        const details = MediaTools.parseName( subtitle.releaseName );

        if ( typeof details.season === 'number' && !isNaN( details.season ) ) {
            return details.season + seasonOffset;
        }
    }

    protected getSubtitleReleaseEpisode ( subtitle : ISubtitle, episodeOffset : number = 0 ) : number {
        const details = MediaTools.parseName( subtitle.releaseName );

        if ( typeof details.episode === 'number' && !isNaN( details.episode ) ) {
            return details.episode + episodeOffset;
        }
    }
}

export interface ISynchronizeAction {
    name : string;
    label : string;
    icon : string;
    primary : boolean;
    additionalSubtitlesCount : number;
}

export interface IGroupedLocalSubtitle {
    media : PlayableMediaRecord;
    subtitles : ILocalSubtitle[];
}
