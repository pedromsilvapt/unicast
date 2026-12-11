import { Route } from "../BaseController";
import { BaseTableController } from "../BaseTableController";
import { Request, Response } from "restify";
import { ResourceNotFoundError } from "restify-errors";
import { WatchRunRecord, WatchRunsTable } from '../../Database/Database';
import { MediaKind } from '../../MediaRecord';
import { Knex } from 'knex';

export class WatchRunsController extends BaseTableController<WatchRunRecord> {
    defaultSortField : string = 'startedAt';

    defaultSortFieldDirection : 'asc' | 'desc' = 'desc';

    sortingFields : string[] = [ 'startedAt', 'endedAt', 'createdAt', 'title' ];

    searchFields : string[] = [ 'title' ];

    get table () : WatchRunsTable {
        return this.server.database.tables.watchRuns;
    }

    getQuery ( req : Request, res : Response, query : Knex.QueryBuilder ) : Knex.QueryBuilder {
        query = super.getQuery( req, res, query );

        if ( req.query.mediaKind != null ) {
            query = query.where( 'mediaKind', req.query.mediaKind );
        }

        if ( req.query.mediaId != null ) {
            query = query.where( 'mediaId', +req.query.mediaId );
        }

        return query;
    }

    async transformAll ( req : Request, res : Response, runs : WatchRunRecord[] ) : Promise<any[]> {
        runs = await super.transformAll( req, res, runs );

        for ( const run of runs ) {
            ( run as any ).stats = await this.server.media.watchRuns.getStats( run );
        }

        return runs;
    }

    @Route( 'get', '/suggestions/:kind/:id' )
    async suggestions ( req : Request, res : Response ) {
        return this.server.media.watchRuns.suggestions( req.params.kind as MediaKind, req.params.id );
    }

    // NOTE: create/update/delete keep the routes inherited from BaseTableController. Do not use @ValidateBody here:
    // the decorator mutates the inherited route declaration, which is shared with every other table controller.
    async create ( req : Request, res : Response ) : Promise<WatchRunRecord> {
        const run = await this.server.media.watchRuns.create( req.body );

        return this.runTransforms( req, res, run );
    }

    async update ( req : Request, res : Response ) : Promise<WatchRunRecord> {
        const run = await this.server.media.watchRuns.update( req.params.id, req.body );

        return this.runTransforms( req, res, run );
    }

    async delete ( req : Request, res : Response ) : Promise<{ success : boolean }> {
        const success = await this.server.media.watchRuns.delete( req.params.id );

        if ( !success ) {
            throw new ResourceNotFoundError( `Could not find resource with id "${ req.params.id }".` );
        }

        return { success };
    }
}
