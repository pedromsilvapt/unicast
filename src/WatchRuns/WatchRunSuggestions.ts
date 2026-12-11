export interface SuggestionEpisode {
    id ?: string;
    seasonNumber : number;
    number : number;
    title : string;
    airedAt ?: Date | null;
    addedAt ?: Date | null;
}

export interface SuggestionHistoryEntry {
    mediaId : string;
    createdAt ?: Date;
    updatedAt ?: Date;
}

export interface SuggestionExistingRun {
    startedAt : Date;
    endedAt : Date | null;
}

export type WatchRunSuggestionState = 'complete' | 'contiguous' | 'gaps';

export interface WatchRunSuggestionEpisode {
    id : string;
    seasonNumber : number;
    number : number;
    title : string;
}

export interface WatchRunSuggestion {
    startedAt : Date;
    endedAt : Date;
    first : WatchRunSuggestionEpisode;
    last : WatchRunSuggestionEpisode;
    episodesCount : number;
    state : WatchRunSuggestionState;
}

const episodeKey = ( ep : SuggestionEpisode ) => `${ ep.seasonNumber }x${ ep.number }`;

/**
 * A new segment starts when an episode is watched whose ordinal is more than this many episodes below
 * the highest ordinal reached in the current segment.
 */
const RESTART_TOLERANCE = 2;

/**
 * Groups the watch history of a show (or season) into viewing segments, by walking the history chronologically
 * and starting a new segment whenever the episode watched goes back noticeably (a restart). Segments are
 * sequential in time, so they never overlap. Specials (season 0) are ignored.
 *
 * Segments overlapping any existing run are excluded. Returns the most recent segments first.
 */
export function computeWatchRunSuggestions (
    episodes : SuggestionEpisode[],
    history : SuggestionHistoryEntry[],
    existingRuns : SuggestionExistingRun[] = []
) : WatchRunSuggestion[] {
    const scope = episodes.filter( ep => ep.seasonNumber != null && ep.number != null && ep.seasonNumber !== 0 );

    // Sequential ordinal of each distinct (season, number) pair, so that duplicate copies of the same episode share it
    const keys = new Set( [ ...scope ].sort( ( a, b ) => a.seasonNumber - b.seasonNumber || a.number - b.number ).map( episodeKey ) );
    const ordinals = new Map( Array.from( keys ).map( ( key, index ) => [ key, index ] as [ string, number ] ) );
    const ordinalOf = ( ep : SuggestionEpisode ) => ordinals.get( episodeKey( ep ) );

    const episodesById = new Map( scope.map( ep => [ ep.id, ep ] ) );

    const entries = history
        .filter( entry => entry.createdAt != null && episodesById.has( entry.mediaId ) )
        .sort( ( a, b ) => new Date( a.createdAt ).getTime() - new Date( b.createdAt ).getTime() );

    interface Segment {
        entries : SuggestionHistoryEntry[];
        ordinals : Set<number>;
        maxOrdinal : number;
    }

    const segments : Segment[] = [];

    let current : Segment | null = null;

    for ( const entry of entries ) {
        const ordinal = ordinalOf( episodesById.get( entry.mediaId ) );

        if ( current == null || ordinal < current.maxOrdinal - RESTART_TOLERANCE ) {
            current = { entries: [], ordinals: new Set(), maxOrdinal: ordinal };

            segments.push( current );
        }

        current.entries.push( entry );
        current.ordinals.add( ordinal );
        current.maxOrdinal = Math.max( current.maxOrdinal, ordinal );
    }

    const toEpisode = ( entry : SuggestionHistoryEntry ) : WatchRunSuggestionEpisode => {
        const ep = episodesById.get( entry.mediaId );

        return { id: ep.id, seasonNumber: ep.seasonNumber, number: ep.number, title: ep.title };
    };

    const suggestions : WatchRunSuggestion[] = [];

    for ( const segment of segments ) {
        const firstEntry = segment.entries[ 0 ];
        const lastEntry = segment.entries[ segment.entries.length - 1 ];

        const startedAt = new Date( firstEntry.createdAt );
        const endedAt = new Date( Math.max( ...segment.entries.map( e => new Date( e.updatedAt ?? e.createdAt ).getTime() ) ) );

        const overlaps = existingRuns.some( run => {
            const runStart = new Date( run.startedAt ).getTime();
            const runEnd = run.endedAt != null ? new Date( run.endedAt ).getTime() : Infinity;

            return startedAt.getTime() <= runEnd && endedAt.getTime() >= runStart;
        } );

        if ( overlaps ) {
            continue;
        }

        suggestions.push( {
            startedAt, endedAt,
            first: toEpisode( firstEntry ),
            last: toEpisode( lastEntry ),
            episodesCount: segment.ordinals.size,
            state: computeState( segment.ordinals, scope, ordinalOf, endedAt ),
        } );
    }

    return suggestions.reverse();
}

function computeState ( watched : Set<number>, scope : SuggestionEpisode[], ordinalOf : ( ep : SuggestionEpisode ) => number, endedAt : Date ) : WatchRunSuggestionState {
    // Episodes that were not yet available (aired, or else added) when the segment ended are not required
    const required = scope.filter( ep => {
        const available = ep.airedAt ?? ep.addedAt;

        return available == null || new Date( available ).getTime() <= endedAt.getTime();
    } );

    if ( required.every( ep => watched.has( ordinalOf( ep ) ) ) ) {
        return 'complete';
    }

    const min = Math.min( ...watched );
    const max = Math.max( ...watched );

    for ( let ordinal = min; ordinal <= max; ordinal++ ) {
        if ( !watched.has( ordinal ) ) {
            return 'gaps';
        }
    }

    return 'contiguous';
}
