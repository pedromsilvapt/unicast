import { interpolatePlayErrorCommand, playErrorCommandEnvironment, PlayErrorCommandVariables } from "./PlayErrorCommand";

const test = require('blue-tape');

const variables : PlayErrorCommandVariables = {
    device: 'Living Room',
    mediaKind: 'movie',
    mediaId: '42',
    mediaTitle: 'Some Movie',
    error: 'Device unreachable',
};

test( "PlayErrorCommand: interpolate placeholders", ( t ) => {
    t.deepEqual(
        interpolatePlayErrorCommand( [ 'notify', '${device}', '${mediaKind}/${mediaId}', '${mediaTitle}: ${error}', '${unknown}' ], variables ),
        [ 'notify', 'Living Room', 'movie/42', 'Some Movie: Device unreachable', '${unknown}' ]
    );

    t.end();
} );

test( "PlayErrorCommand: environment with missing values", ( t ) => {
    t.deepEqual( playErrorCommandEnvironment( { ...variables, mediaId: undefined, error: null } ), {
        device: 'Living Room',
        mediaKind: 'movie',
        mediaId: '',
        mediaTitle: 'Some Movie',
        error: '',
    } );

    t.end();
} );
