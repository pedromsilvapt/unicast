import { MediaStream, MediaStreamType } from './MediaStream';
import { SubsPipeline, Pipeline, StreamReader, ParserPipeline, ContextManager, DecoderPipeline, LazyPipeline, StdContext, MessageKind, SubLine } from 'subbox';
import { detect } from 'jschardet';
import { toArray } from 'data-async-iterators';
import { detectLanguage } from '../../Subtitles/SubtitlesLanguage';
import * as path from 'path';

export function replaceExtension ( filename : string, extension : string ) : string {
    if ( !filename || !extension ) {
        return filename;
    }

    const ext = path.extname( filename );

    return filename.slice( 0, filename.length - ext.length ) + '.' + extension;
}

export abstract class SubtitlesMediaStream extends MediaStream {
    static is ( stream : MediaStream ) : stream is SubtitlesMediaStream {
        return stream.type == MediaStreamType.Subtitles;
    }

    type : MediaStreamType = MediaStreamType.Subtitles;

    format : string;

    encoding : string = null;

    language : string = null;

    async autoDetectEncoding () {
        const reader = this.reader();

        const content = await new Promise<Buffer>((resolve, reject) => {
            const buffers: Buffer[] = [];
            reader.on('data', bf => buffers.push(bf));
            reader.on('end', () => resolve(Buffer.concat(buffers as any)));
            reader.on('error', err => reject(err));
        });

        this.encoding = detect( content ).encoding;
    }

    async autoDetectLanguage () : Promise<string> {
        const messages = await toArray( this.pipeline().run( new StdContext() ) );

        const lines = messages.filter( s => s.kind == MessageKind.Data ).map( s => ( s.payload as SubLine ).text );

        const text = lines.join( '\n' );

        return detectLanguage( text );
    }

    toJSON () {
        return {
            ...super.toJSON(),
            format: this.format,
            language: this.language
        };
    }

    pipeline () : SubsPipeline {
        return Pipeline.create(
            new LazyPipeline<void, NodeJS.ReadableStream, ContextManager>( () => this.open() ),
            new StreamReader( this.format ),
            new DecoderPipeline( this.encoding ),
            new ParserPipeline()
        );
    }
}
