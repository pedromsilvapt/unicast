import { computeWatchRunSuggestions, SuggestionEpisode, SuggestionHistoryEntry } from "./WatchRunSuggestions";
import { restoredWatchedIds } from "./WatchRunsManager";

const test = require('blue-tape');

const day = ( n : number ) => new Date( Date.UTC( 2026, 0, 1 ) + n * 24 * 3600 * 1000 );

// 2 seasons of 4 episodes, all aired before day 0, plus one special
const episodes : SuggestionEpisode[] = [
    { id: '100', seasonNumber: 0, number: 1, title: 'Special', airedAt: day( -100 ) },
    ...[ 1, 2 ].flatMap( season => [ 1, 2, 3, 4 ].map( number => ( {
        id: `${ season }${ number }`, seasonNumber: season, number, title: `S${ season }E${ number }`, airedAt: day( -100 ),
    } ) ) ),
];

const watch = ( id : string, n : number ) : SuggestionHistoryEntry => ( { mediaId: id, createdAt: day( n ), updatedAt: day( n + 0.01 ) } );

const allInOrder = ( start : number ) => [ '11', '12', '13', '14', '21', '22', '23', '24' ].map( ( id, i ) => watch( id, start + i ) );

test( "WatchRunSuggestions: splits two full viewings", ( t ) => {
    const suggestions = computeWatchRunSuggestions( episodes, [ ...allInOrder( 0 ), ...allInOrder( 100 ) ] );

    t.equal( suggestions.length, 2 );

    // Most recent first
    t.deepEqual( suggestions.map( s => s.startedAt ), [ day( 100 ), day( 0 ) ] );
    t.deepEqual( suggestions.map( s => s.state ), [ 'complete', 'complete' ] );
    t.deepEqual( suggestions.map( s => s.episodesCount ), [ 8, 8 ] );
    t.equal( suggestions[ 1 ].first.id, '11' );
    t.equal( suggestions[ 1 ].last.id, '24' );
    t.deepEqual( suggestions[ 1 ].endedAt, day( 7.01 ) );

    t.end();
} );

test( "WatchRunSuggestions: small step backs and specials do not split", ( t ) => {
    const history = [ watch( '11', 0 ), watch( '12', 1 ), watch( '13', 2 ), watch( '12', 3 ), watch( '100', 4 ), watch( '14', 5 ) ];

    const suggestions = computeWatchRunSuggestions( episodes, history );

    t.equal( suggestions.length, 1 );
    t.equal( suggestions[ 0 ].episodesCount, 4 );
    t.equal( suggestions[ 0 ].state, 'contiguous' );

    t.end();
} );

test( "WatchRunSuggestions: contiguous vs gaps", ( t ) => {
    t.equal( computeWatchRunSuggestions( episodes, [ watch( '12', 0 ), watch( '13', 1 ) ] )[ 0 ].state, 'contiguous' );
    t.equal( computeWatchRunSuggestions( episodes, [ watch( '11', 0 ), watch( '13', 1 ) ] )[ 0 ].state, 'gaps' );

    t.end();
} );

test( "WatchRunSuggestions: complete ignores episodes not yet aired", ( t ) => {
    const withFuture = episodes.map( ep => ep.seasonNumber === 2 ? { ...ep, airedAt: day( 50 ) } : ep );

    const suggestions = computeWatchRunSuggestions( withFuture, [ watch( '11', 0 ), watch( '12', 1 ), watch( '13', 2 ), watch( '14', 3 ) ] );

    t.equal( suggestions[ 0 ].state, 'complete' );

    t.end();
} );

test( "WatchRunSuggestions: duplicate copies count once", ( t ) => {
    const withCopy = [ ...episodes, { id: '11b', seasonNumber: 1, number: 1, title: 'S1E1 (copy)', airedAt: day( -100 ) } ];

    const suggestions = computeWatchRunSuggestions( withCopy, [ watch( '11', 0 ), watch( '11b', 1 ), watch( '12', 2 ) ] );

    t.equal( suggestions.length, 1 );
    t.equal( suggestions[ 0 ].episodesCount, 2 );

    t.end();
} );

test( "WatchRunSuggestions: excludes segments overlapping existing runs", ( t ) => {
    const history = [ ...allInOrder( 0 ), ...allInOrder( 100 ) ];

    const suggestions = computeWatchRunSuggestions( episodes, history, [ { startedAt: day( 99 ), endedAt: null } ] );

    t.equal( suggestions.length, 1 );
    t.deepEqual( suggestions[ 0 ].startedAt, day( 0 ) );

    t.end();
} );

test( "WatchRuns: restored flags", ( t ) => {
    const run = {
        snapshot: [ '1', '2', '3', '4' ],
        watchedDuring: [ '1', '5' ],
        unwatchedDuring: [ '2', '6' ],
    };

    t.deepEqual( Array.from( restoredWatchedIds( run ) ).sort(), [ '1', '3', '4', '5' ] );
    t.deepEqual( Array.from( restoredWatchedIds( { snapshot: null, watchedDuring: null, unwatchedDuring: null } ) ), [] );

    t.end();
} );
