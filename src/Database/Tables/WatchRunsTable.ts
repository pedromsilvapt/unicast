import { MediaKind, MediaRecord } from '../../MediaRecord';
import { Converters, FieldConverters } from '../Converters';
import { BaseTable, DatabaseTables, createMediaRecordPolyMap } from '../Database';
import { BelongsToOnePolyRelation } from '../Relations/OneToOnePolyRelation';
import { PolyRelationMap } from '../Relations/PolyRelation';
import { BaseRecord, BaseRecordSql, TimestampedRecord, TimestampedRecordSql } from './BaseTable';

export class WatchRunsTable extends BaseTable<WatchRunRecord> {
    tableName : string = 'watchRuns';

    dateFields = [ 'createdAt', 'updatedAt', 'startedAt', 'endedAt' ];

    declare relations: {
        record: BelongsToOnePolyRelation<WatchRunRecord, MediaRecord, { record: MediaRecord }>;
    }

    fieldConverters: FieldConverters<WatchRunRecord, WatchRunRecordSql> = {
        id: Converters.id(),
        mediaId: Converters.id(),
        snapshot: Converters.json<string[]>(),
        watchedDuring: Converters.json<string[]>(),
        unwatchedDuring: Converters.json<string[]>(),
        startedAt: Converters.date(),
        endedAt: Converters.date(),
        createdAt: Converters.date(),
        updatedAt: Converters.date(),
    };

    installRelations ( tables : DatabaseTables ) {
        const map : PolyRelationMap<MediaRecord> = createMediaRecordPolyMap( tables );

        return {
            record: new BelongsToOnePolyRelation( 'record', map, 'mediaKind', 'mediaId' ),
        };
    }
}

export interface WatchRunRecord extends BaseRecord, TimestampedRecord {
    mediaId : string;
    mediaKind : MediaKind;
    title : string | null;
    startedAt : Date;
    /** When null, the run is active */
    endedAt : Date | null;
    /** Ids of the playables that were watched when the run started (or was reopened) */
    snapshot : string[] | null;
    /** Ids of the playables watched (by playback or manually) during the run */
    watchedDuring : string[] | null;
    /** Ids of the playables manually marked as unwatched during the run */
    unwatchedDuring : string[] | null;
}

export interface WatchRunRecordSql extends BaseRecordSql, TimestampedRecordSql {
    mediaId : number;
    snapshot : string;
    watchedDuring : string;
    unwatchedDuring : string;
    startedAt : number;
    endedAt : number;
}
