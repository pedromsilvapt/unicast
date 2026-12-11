import type { Knex } from 'knex';
import { AllMediaKinds } from '../../MediaRecord';

export async function up ( knex : Knex ) : Promise<void> {
    await knex.schema.createTable( 'watchRuns', table => {
        table.increments( 'id' );
        table.integer( 'mediaId' );
        table.enum( 'mediaKind', AllMediaKinds );
        table.string( 'title' ).nullable();
        table.datetime( 'startedAt' ).notNullable();
        table.datetime( 'endedAt' ).nullable();
        // Playable ids: watched when the run started, then watched/unwatched during the run
        table.json( 'snapshot' ).nullable();
        table.json( 'watchedDuring' ).nullable();
        table.json( 'unwatchedDuring' ).nullable();
        table.timestamps( /* useTimestamps */ false, /* defaultToNow */ false, /* useCamelCase */ true );

        table.foreign( [ 'mediaId', 'mediaKind' ] ).references( [ 'id', 'kind' ] ).inTable( 'media' ).onDelete( 'CASCADE' ).onUpdate( 'CASCADE' );
        table.index( [ 'mediaKind', 'mediaId' ] );
    } );

    // At most one active run per media item
    await knex.raw( 'CREATE UNIQUE INDEX "watchRuns_active_unique" ON "watchRuns" ("mediaKind", "mediaId") WHERE "endedAt" IS NULL' );
}

export async function down ( knex : Knex ) : Promise<void> {
    await knex.schema.dropTableIfExists( 'watchRuns' );
}
