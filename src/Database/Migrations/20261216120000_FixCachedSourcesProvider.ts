import type { Knex } from 'knex';

/**
 * Cached media sources were saved with the provider `file`, which does not exist: the provider for local files is
 * called `filesystem`. As a consequence, media with a ready cache could not be played.
 */
export async function up ( knex : Knex ) : Promise<void> {
    const wrong = '"provider":"file"';
    const right = '"provider":"filesystem"';

    await knex.raw(
        'UPDATE mediaSourcesCache SET sources = replace( sources, ?, ? ) WHERE instr( sources, ? ) > 0',
        [ wrong, right, wrong ]
    );
}

export async function down ( knex : Knex ) : Promise<void> {
    // The old value never worked, so there is nothing meaningful to revert.
}
