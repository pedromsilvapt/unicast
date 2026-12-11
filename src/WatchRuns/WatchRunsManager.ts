import type { MediaManager } from '../UnicastServer';
import type { DatabaseTables, WatchRunRecord, WatchRunsTable } from '../Database/Database';
import { MediaKind, MediaRecord, PlayableMediaRecord, isTvEpisodeRecord } from '../MediaRecord';
import { Semaphore } from 'data-semaphore';
import { collect, groupingBy } from 'data-collectors';
import { InvalidArgumentError, ResourceNotFoundError } from 'restify-errors';
import { computeWatchRunSuggestions, WatchRunSuggestion } from './WatchRunSuggestions';

/**
 * Set union (a ∪ b) of two lists, as a list without duplicates: the elements of `a` first, then the new ones of `b`
 */
export function unionArray<T> ( a : Iterable<T> | null | undefined, b : Iterable<T> | null | undefined ) : T[] {
    return Array.from( new Set( [ ...a ?? [], ...b ?? [] ] ) );
}

/**
 * Set difference (a − b) of two lists: the elements of `a` that are not in `b`, keeping their order
 */
export function differenceArray<T> ( a : Iterable<T> | null | undefined, b : Iterable<T> | null | undefined ) : T[] {
    const excluded = new Set( b ?? [] );

    return Array.from( a ?? [] ).filter( item => !excluded.has( item ) );
}

/**
 * Identifies a media record across kinds: ids are only unique per kind (a movie and an episode can share the same id)
 */
function mediaKey ( kind : MediaKind, id : string | number ) : string {
    return kind + ':' + id;
}

/**
 * The playables watched once a run is closed: (snapshot ∪ watchedDuring) − unwatchedDuring
 */
export function restoredWatchedIds ( run : Pick<WatchRunRecord, 'snapshot' | 'watchedDuring' | 'unwatchedDuring'> ) : Set<string> {
    return new Set( differenceArray( unionArray( run.snapshot, run.watchedDuring ), run.unwatchedDuring ) );
}

export interface WatchRunInput {
    mediaKind ?: MediaKind;
    mediaId ?: string;
    title ?: string | null;
    startedAt ?: Date | string | number;
    endedAt ?: Date | string | number | null;
}

export interface WatchRunStats {
    /** Number of (distinct) playables watched during the run */
    watched : number;
    /** Number of (distinct) playables belonging to the run's item */
    total : number;
}

/**
 * Watch runs track a rewatch of a media item (show, season, movie or custom), with three sets of playable ids:
 *  - `snapshot`: watched when the run started (or was reopened);
 *  - `watchedDuring`: watched (by playback or manually) during the run;
 *  - `unwatchedDuring`: manually marked unwatched during the run.
 *
 * Starting a run marks all its playables as unwatched; from then on the watch tracker updates the flags as usual,
 * and the run only records the changes in the sets. Closing (or deleting) an active run restores the flags to
 * (snapshot ∪ watchedDuring) − unwatchedDuring.
 */
export class WatchRunsManager {
    readonly mediaManager : MediaManager;

    /**
     * Shared with the watch tracker: applying a run's flags and counters must not interleave with a playback (or a
     * manual mark) updating them. Neither side calls into the other while holding it, so this cannot deadlock.
     */
    protected get semaphore () : Semaphore {
        return this.mediaManager.watchTracker.semaphore;
    }

    constructor ( mediaManager : MediaManager ) {
        this.mediaManager = mediaManager;
    }

    get tables () : DatabaseTables {
        return this.mediaManager.database.tables;
    }

    get table () : WatchRunsTable {
        return this.tables.watchRuns;
    }

    // #region Queries

    isActive ( run : WatchRunRecord ) : boolean {
        return run.endedAt == null;
    }

    async findActive () : Promise<WatchRunRecord[]> {
        return this.table.find( q => q.whereNull( 'endedAt' ) );
    }

    getPlayables ( run : Pick<WatchRunRecord, 'mediaKind' | 'mediaId'> ) : Promise<PlayableMediaRecord[]> {
        return this.mediaManager.getPlayables( run.mediaKind, run.mediaId );
    }

    /**
     * The (distinct) ids of the playables that the history says were watched between the given dates
     */
    protected async watchedInHistory ( playables : PlayableMediaRecord[], from : Date, to : Date ) : Promise<string[]> {
        if ( playables.length === 0 ) {
            return [];
        }

        const history = await this.tables.history.find( q => q
            .whereIn( 'mediaId', playables.map( p => +p.id ) )
            .where( 'watched', 1 )
            .whereBetween( 'createdAt', [ from.getTime(), to.getTime() ] )
        );

        // The query matches only by id, which is not unique across kinds: keep the rows of the playables' own kinds
        const keys = new Set( playables.map( p => mediaKey( p.kind, p.id ) ) );

        const ids = history.filter( row => keys.has( mediaKey( row.mediaKind, row.mediaId ) ) ).map( row => row.mediaId );

        return Array.from( new Set( ids ) );
    }

    // #endregion

    // #region Flags

    /**
     * Updates the watched flags of the playables to match the given set, and refreshes the counters of their containers.
     */
    protected async applyWatched ( run : WatchRunRecord, watchedIds : Set<string>, playables ?: PlayableMediaRecord[] ) : Promise<void> {
        playables ??= await this.getPlayables( run );

        const changed = playables.filter( p => !!p.watched !== watchedIds.has( p.id ) );

        if ( changed.length === 0 ) {
            return;
        }

        const changedByKind = collect( changed, groupingBy( p => p.kind ) );

        for ( const [ kind, ofKind ] of changedByKind ) {
            const table = this.mediaManager.getTable( kind );

            const changedByFlag = collect( ofKind, groupingBy( p => watchedIds.has( p.id ) ) );

            for ( const [ flag, records ] of changedByFlag ) {
                await table.updateMany( q => q.whereIn( 'id', records.map( r => +r.id ) ), { watched: flag } );

                for ( const record of records ) {
                    // MARK UNAWAITED
                    Promise.resolve( this.mediaManager.server.repositories.watch( record, flag ) ).catch( err => {
                        this.mediaManager.server.logger.error( 'watch-runs', err?.message ?? err );
                    } );
                }
            }
        }

        await this.refreshCounters( run );
    }

    /**
     * Recomputes the season/show watched counters affected by the run
     */
    protected async refreshCounters ( run : Pick<WatchRunRecord, 'mediaKind' | 'mediaId'> ) : Promise<void> {
        const showId = await this.findShowId( run );

        const show = showId != null ? await this.tables.shows.get( showId ) : null;

        if ( show == null ) {
            return;
        }

        const seasons = await this.tables.shows.relations.seasons.load( show );
        const seasonsEpisodes = await this.tables.seasons.relations.episodes.loadAll( seasons );

        for ( const [ index, season ] of seasons.entries() ) {
            const changes = await this.tables.seasons.repairEpisodesCount( season, seasonsEpisodes[ index ] );

            await this.tables.seasons.updateIfChanged( season, changes );

            Object.assign( season, changes );
        }

        await this.tables.shows.updateIfChanged( show, await this.tables.shows.repairEpisodesCount( show, seasons ) );
    }

    /**
     * The id of the show the run's item belongs to (itself, for shows), or null for movies and custom media
     */
    protected async findShowId ( run : Pick<WatchRunRecord, 'mediaKind' | 'mediaId'> ) : Promise<string | null> {
        if ( run.mediaKind === MediaKind.TvShow ) {
            return run.mediaId;
        }

        if ( run.mediaKind === MediaKind.TvSeason ) {
            const season = await this.tables.seasons.get( run.mediaId );

            return season?.tvShowId ?? null;
        }

        return null;
    }

    /**
     * Prepares a run to start (or reopen): takes a snapshot of what is watched now. Manual unmarks from a previous
     * activation are discarded: they were already applied when it was closed, and the new snapshot reflects them
     * (keeping them would wrongly unmark anything watched again since then, once the run closes).
     *
     * The run must be persisted before calling `applyActive`, so the snapshot is never lost if applying the flags fails.
     */
    protected async prepareActivation ( run : WatchRunRecord ) : Promise<PlayableMediaRecord[]> {
        await this.validateActivation( run );

        const playables = await this.getPlayables( run );

        run.snapshot = playables.filter( p => p.watched ).map( p => p.id );
        run.unwatchedDuring = [];

        return playables;
    }

    /**
     * Leaves watched only what was watched during the (active) run
     */
    protected async applyActive ( run : WatchRunRecord, playables ?: PlayableMediaRecord[] ) : Promise<void> {
        await this.applyWatched( run, new Set( run.watchedDuring ?? [] ), playables );
    }

    /**
     * Restores the watched flags of a run that is being closed or deleted
     */
    protected async restore ( run : WatchRunRecord ) : Promise<void> {
        await this.applyWatched( run, restoredWatchedIds( run ) );
    }

    // #endregion

    // #region Mutations

    /**
     * Parses a date input: `undefined` (not given) returns the fallback, `null` or `''` clears it
     */
    protected parseDate ( value : Date | string | number | null | undefined, field : string, fallback ?: Date | null ) : Date | null | undefined {
        if ( value === void 0 ) return fallback;
        if ( value === null || value === '' ) return null;

        const date = new Date( value );

        if ( isNaN( date.getTime() ) ) {
            throw new InvalidArgumentError( `Invalid date for "${ field }".` );
        }

        return date;
    }

    /**
     * Checks that a run can be active on this media: there is no other active run on it, nor on its show
     * (for seasons) or on any of its seasons (for shows).
     */
    protected async validateActivation(run: WatchRunRecord): Promise<void> {
        // NOTE We are getting all the active runs here. This falls on the assumption that active runs are shortlived,
        // and eventually get closed, so their number does not grow indefinitely over time
        const activeRuns = ( await this.findActive() ).filter( other => other.id !== run.id );

        const isActive = ( kind : MediaKind, ids : string[] ) => activeRuns.some( other => other.mediaKind === kind && ids.includes( other.mediaId ) );

        if ( isActive( run.mediaKind, [ run.mediaId ] ) ) {
            throw new InvalidArgumentError( `There is already an active watch run for this ${ run.mediaKind }.` );
        }

        if ( run.mediaKind === MediaKind.TvShow ) {
            const seasons = await this.mediaManager.getSeasons( run.mediaId );

            if ( isActive( MediaKind.TvSeason, seasons.map( s => s.id ) ) ) {
                throw new InvalidArgumentError( `A season of this show already has an active watch run. Close it first.` );
            }
        } else if ( run.mediaKind === MediaKind.TvSeason ) {
            const season = await this.tables.seasons.get( run.mediaId );

            if ( season != null && isActive( MediaKind.TvShow, [ season.tvShowId ] ) ) {
                throw new InvalidArgumentError( `The show of this season already has an active watch run. Close it first.` );
            }
        }
    }

    protected validateDates ( run : WatchRunRecord ) : void {
        if ( run.startedAt == null ) {
            throw new InvalidArgumentError( `The start date is required.` );
        }

        if ( run.endedAt != null && run.endedAt.getTime() < run.startedAt.getTime() ) {
            throw new InvalidArgumentError( `The end date cannot be before the start date.` );
        }
    }

    async create ( input : WatchRunInput ) : Promise<WatchRunRecord> {
        return this.semaphore.use( async () => {
            if ( input.mediaKind == null || input.mediaId == null ) {
                throw new InvalidArgumentError( `The media kind and id are required.` );
            }

            const media = await this.mediaManager.get( input.mediaKind, '' + input.mediaId );

            if ( media == null ) {
                throw new ResourceNotFoundError( `Could not find ${ input.mediaKind } "${ input.mediaId }".` );
            }

            const run : WatchRunRecord = {
                mediaKind: media.kind,
                mediaId: media.id,
                title: input.title || null,
                startedAt: this.parseDate( input.startedAt, 'startedAt' ),
                endedAt: this.parseDate( input.endedAt, 'endedAt', null ),
                snapshot: [],
                watchedDuring: [],
                unwatchedDuring: [],
            };

            this.validateDates( run );

            if ( this.isActive( run ) ) {
                const playables = await this.prepareActivation( run );

                // A run can start in the past: whatever was already watched since then belongs to it
                run.watchedDuring = await this.watchedInHistory( playables, run.startedAt, new Date() );

                // Persist the snapshot before touching any flag
                const created = await this.table.create( run );

                await this.applyActive( run, playables );

                return this.table.get( created.id );
            } else {
                // A past run: record what the history says was watched during it
                const playables = await this.getPlayables( run );

                run.watchedDuring = await this.watchedInHistory( playables, run.startedAt, run.endedAt );
            }

            return this.table.get( ( await this.table.create( run ) ).id );
        } );
    }

    async update ( id : string, input : WatchRunInput ) : Promise<WatchRunRecord> {
        return this.semaphore.use( async () => {
            const run = await this.table.get( id );

            if ( run == null ) {
                throw new ResourceNotFoundError( `Could not find watch run "${ id }".` );
            }

            const next : WatchRunRecord = {
                ...run,
                title: input.title !== void 0 ? ( input.title || null ) : run.title,
                startedAt: this.parseDate( input.startedAt, 'startedAt', run.startedAt ),
                endedAt: this.parseDate( input.endedAt, 'endedAt', run.endedAt ),
            };

            this.validateDates( next );

            const closing = this.isActive( run ) && !this.isActive( next );
            const reopening = !this.isActive( run ) && this.isActive( next );

            // Closing restores the flags before persisting: if anything fails, the run stays active and can be closed again
            if ( closing ) {
                await this.restore( next );
            }

            const playables = reopening ? await this.prepareActivation( next ) : null;

            // Reopening: also count what was watched (by playback) while the run was closed
            if ( reopening ) {
                const history = await this.watchedInHistory( playables, next.startedAt, new Date() );

                next.watchedDuring = unionArray( next.watchedDuring, history );
            }

            await this.table.update( id, {
                title: next.title,
                startedAt: next.startedAt,
                endedAt: next.endedAt,
                snapshot: next.snapshot,
                watchedDuring: next.watchedDuring,
                unwatchedDuring: next.unwatchedDuring,
            } );

            // Reopening applies the flags after persisting the new snapshot, so it is never lost
            if ( reopening ) {
                await this.applyActive( next, playables );
            }

            return this.table.get( id );
        } );
    }

    async delete ( id : string ) : Promise<boolean> {
        return this.semaphore.use( async () => {
            const run = await this.table.get( id );

            if ( run == null ) {
                return false;
            }

            if ( this.isActive( run ) ) {
                await this.restore( run );
            }

            return this.table.delete( id );
        } );
    }

    /**
     * Called when a media item (any kind) is marked watched/unwatched, manually or by playback: records the change
     * in every active run that includes its playables
     */
    async onWatch ( media : MediaRecord, watched : boolean ) : Promise<void> {
        const playables = await this.mediaManager.getPlayables( media.kind, media.id );

        if ( playables.length === 0 ) {
            return;
        }

        const keys = new Set( playables.map( p => mediaKey( p.kind, p.id ) ) );

        const [ into, from ] = watched
            ? [ 'watchedDuring', 'unwatchedDuring' ] as const
            : [ 'unwatchedDuring', 'watchedDuring' ] as const;

        return this.semaphore.use( async () => {
            // There are usually no (or very few) active runs, so the simplest approach is to check each one of them
            for ( const run of await this.findActive() ) {
                const ids = ( await this.getPlayables( run ) ).filter( p => keys.has( mediaKey( p.kind, p.id ) ) ).map( p => p.id );

                if ( ids.length > 0 ) {
                    // Move the ids from one set to the other: into ∪ ids, from − ids
                    await this.table.update( run.id, {
                        [ into ]: unionArray( run[ into ], ids ),
                        [ from ]: differenceArray( run[ from ], ids ),
                    } );
                }
            }
        } );
    }

    // #endregion

    // #region Stats & Suggestions

    async getStats ( run : WatchRunRecord ) : Promise<WatchRunStats> {
        const playables = await this.getPlayables( run );

        const watchedIds = new Set( run.watchedDuring ?? [] );

        // Duplicate copies of the same episode count once, like the season/show counters
        const key = ( p : PlayableMediaRecord ) => isTvEpisodeRecord( p ) ? `${ p.seasonNumber }x${ p.number }` : p.kind + ':' + p.id;

        return {
            watched: new Set( playables.filter( p => watchedIds.has( p.id ) ).map( key ) ).size,
            total: new Set( playables.map( key ) ).size,
        };
    }

    async suggestions ( kind : MediaKind, id : string ) : Promise<WatchRunSuggestion[]> {
        if ( kind !== MediaKind.TvShow && kind !== MediaKind.TvSeason ) {
            return [];
        }

        const playables = await this.mediaManager.getPlayables( kind, id );
        const episodes = playables.filter( isTvEpisodeRecord );

        if ( episodes.length === 0 ) {
            return [];
        }

        const history = await this.tables.history.find( q => q
            .where( 'mediaKind', MediaKind.TvEpisode )
            .whereIn( 'mediaId', episodes.map( ep => +ep.id ) )
            .where( 'watched', 1 )
            .orderBy( 'createdAt', 'asc' )
        );

        const existingRuns = await this.table.find( q => q.where( { mediaKind: kind, mediaId: +id } ) );

        return computeWatchRunSuggestions( episodes, history, existingRuns );
    }

    // #endregion
}
