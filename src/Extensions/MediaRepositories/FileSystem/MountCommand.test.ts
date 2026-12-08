import { interpolateMountCommand, mountCommandEnvironment, MountCommandVariables } from "./MountCommand";

const test = require('blue-tape');

const variables : MountCommandVariables = {
    name: 'hdd-media-5',
    path: '/storage/hdd-media-5',
    displayName: 'MEDIA 5 (D)',
    repository: 'movies',
};

test( "MountCommand: interpolate placeholders", ( t ) => {
    t.deepEqual(
        interpolateMountCommand( [ 'mount', '${mountPath}', '--label=${name}', '${repository}/${displayName}' ], variables ),
        [ 'mount', '/storage/hdd-media-5', '--label=hdd-media-5', 'movies/MEDIA 5 (D)' ]
    );

    t.deepEqual( interpolateMountCommand( [ '${mountPath}${mountPath}' ], variables ), [ '/storage/hdd-media-5/storage/hdd-media-5' ] );

    t.end();
} );

test( "MountCommand: unknown placeholders are left untouched", ( t ) => {
    t.deepEqual( interpolateMountCommand( [ '${unknown}', '${ name }', '{name}', '$name', '${path}', 'plain' ], variables ), [ '${unknown}', '${ name }', '{name}', '$name', '${path}', 'plain' ] );

    t.end();
} );

test( "MountCommand: environment variables", ( t ) => {
    t.deepEqual( mountCommandEnvironment( variables ), {
        name: 'hdd-media-5',
        mountPath: '/storage/hdd-media-5',
        displayName: 'MEDIA 5 (D)',
        repository: 'movies',
    } );

    t.end();
} );
