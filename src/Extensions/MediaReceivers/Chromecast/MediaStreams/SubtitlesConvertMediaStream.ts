import { SubtitlesMediaStream, replaceExtension } from "../../../../MediaProviders/MediaStreams/SubtitlesStream";
import * as srt2vtt from 'srt-to-vtt';
import * as pump from 'pump';

const streamLength = ( stream : NodeJS.ReadableStream ) : Promise<number> => {
    return new Promise<number>( ( resolve, reject ) => {
        let sum : number = 0;

        stream.on( 'data', chunk => {
            sum += chunk.length;
        } ).on( 'end', () => resolve( sum ) ).on( 'error', reject );
    } );
};

export class SubtitlesConvertMediaStream extends SubtitlesMediaStream {
    seekable : boolean = false;

    stream : SubtitlesMediaStream;

    format : string = 'vtt';

    mime : string = 'text/vtt';

    get name () : string {
        return this.stream.name;
    }

    constructor ( stream : SubtitlesMediaStream ) {
        super( stream.id, stream.source );

        this.id = stream.id;

        this.stream = stream;
    }

    get filename () : string {
        return replaceExtension( this.stream.filename, this.format );
    }

    async init () {
        this.language = this.stream.language;

        this.size = await streamLength( this.open() );
    }

    open () {
        return pump( this.stream.open(), srt2vtt() );
    }
}
