import { BaseController, Route } from "../../BaseController";
import { Request, Response } from "restify";
import { IMediaRepository, IVirtualRepository, VirtualRepositoryState } from '../../../MediaRepositories/MediaRepository';
import { MediaKind } from '../../../MediaRecord';
import { MediaSyncReportConfigurable } from '../../../MediaSync';
import { InvalidArgumentError, ResourceNotFoundError } from 'restify-errors';

export class RepositoriesController extends BaseController {
    @Route( 'get', '' )
    async list ( req : Request, res : Response ) : Promise<IMediaRepository[] | IVirtualRepository[]> {
        const repositoriesManager = this.server.repositories;

        const kinds: MediaKind[] = req.query.kinds?.split( ',' )?.map( k => k.trim() as MediaKind );

        const repositories = Array.from( repositoriesManager )
            .filter( repo => kinds == null || kinds.some( kind => repo.hasMediaKind( kind ) ) );

        if ( req.query.virtual == 'true' ) {
            const virtualRepositories: IVirtualRepository[] = [];
            
            for ( let repository of repositories ) {
                let repoVirtualRepositories = await repository.listVirtualRepositories?.();

                if ( repoVirtualRepositories != null ) {
                    for ( let subRepo of repoVirtualRepositories ) {
                        virtualRepositories.push( subRepo ); 
                    }
                } else {
                    virtualRepositories.push( {
                        name: repository.name,
                        displayName: repository.name,
                        state: await repository.available() ? VirtualRepositoryState.Online : VirtualRepositoryState.Offline,
                    } );
                }
            }

            return virtualRepositories;
        }
            
        return repositories.map( repo => repo.toJSON() );
    }

    protected parseBody ( req : Request ) : any {
        return ( typeof req.body === 'string' ? JSON.parse( req.body ) : req.body ) ?? {};
    }

    @Route( 'post', '/match/target' )
    async matchTarget ( req : Request, res : Response ) {
        const { report } = this.parseBody( req ) as { report : MediaSyncReportConfigurable };

        if ( report == null ) {
            throw new InvalidArgumentError( `Missing "report" in the request body.` );
        }

        for ( const repository of this.server.repositories ) {
            const target = await repository.canOverrideMatch( report );

            if ( target != null ) {
                return { repository: repository.name, ...target };
            }
        }

        return null;
    }

    @Route( 'post', '/:name/match' )
    async overrideMatch ( req : Request, res : Response ) {
        const { report, id } = this.parseBody( req ) as { report : MediaSyncReportConfigurable, id : string };

        if ( report == null || id == null ) {
            throw new InvalidArgumentError( `Missing "report" or "id" in the request body.` );
        }

        const repository = this.server.repositories.get( req.params.name );

        if ( repository == null ) {
            throw new ResourceNotFoundError( `Could not find repository "${ req.params.name }".` );
        }

        return repository.overrideMatch( report, '' + id );
    }
}
