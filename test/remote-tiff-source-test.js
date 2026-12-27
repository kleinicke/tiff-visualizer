/** Independently exercise lazy metadata, the real codecs, memory limits and cancellation. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function largeIndexFixture() {
 const count = 1024 * 1024, offsets = 1024 * 1024, counts = 8 * 1024 * 1024, pixels = 16 * 1024 * 1024;
 const bytes = Buffer.alloc(pixels + 512 * 512 * 2);
 bytes.write('II'); bytes.writeUInt16LE(42, 2); bytes.writeUInt32LE(8, 4);
 const entries = [[256,4,1,512*1024],[257,4,1,512*1024],[258,3,1,16],[259,3,1,1],[262,3,1,1],
  [277,3,1,1],[322,4,1,512],[323,4,1,512],[324,4,count,offsets],[325,4,count,counts]];
 bytes.writeUInt16LE(entries.length,8);
 entries.forEach(([tag,type,n,value],i)=>{const at=10+i*12;bytes.writeUInt16LE(tag,at);bytes.writeUInt16LE(type,at+2);bytes.writeUInt32LE(n,at+4);bytes.writeUInt32LE(value,at+8);});
 for(const index of [0,count-1]){bytes.writeUInt32LE(pixels,offsets+index*4);bytes.writeUInt32LE(512*512*2,counts+index*4);}
 for(let at=pixels;at<bytes.length;at+=2)bytes.writeUInt16LE(1234,at);
 return bytes;
}
async function main() {
 const wasm = await import('../media/wasm/tiff-wasm.js');
 await wasm.default({module_or_path:fs.readFileSync('media/wasm/tiff-wasm.wasm')});
 const {TiffRangeSource,remoteTileConcurrency}=await import('../out/media/modules/remote-tiff-source.js');
 const {RangedTiff,mergeSlices}=await import('../out/media/modules/ranged-tiff.js');
 const {parsePageDirectory}=await import('../out/media/modules/tiff-pages.js');
 global.__tiffVisualizerDecoderWarmup = { wasmModulePromise: WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm')) };
 const { getWasmModule } = await import('../out/media/modules/tiff-wasm-wrapper.js');
 const appModule = await getWasmModule();
 assert.equal(typeof appModule.remote_tiff_ifd, 'function', 'the application wrapper must expose the lazy parser');

 const original=global.fetch;
 let source, served=0, requests=0;
 global.fetch=async (_url, options)=>{
  assert.equal(options.cache,'no-store');
  if(options.signal?.aborted)throw new DOMException('Aborted','AbortError');
  const match=/^bytes=(\d+)-(\d+)$/.exec(new Headers(options.headers).get('range'));
  assert.ok(match);const start=+match[1],end=Math.min(+match[2],source.length-1);
  assert.ok(start<=end,'never ask past EOF');requests++;served+=end-start+1;
  return new Response(source.subarray(start,end+1),{status:206,headers:{'content-range':`bytes ${start}-${end}/${source.length}`}});
 };
 try {
  // Index reads must return independently writable slices. The directory
  // patcher modifies its copy in place, never the shared cached block.
  source=Buffer.from(Array.from({length:32768+7},(_,i)=>i%251));
  const slices=new TiffRangeSource('https://test.invalid/index');
  for(const [offset,length] of [[4,4],[16381,8],[8192,21000],[32760,16],[32775,4]]) {
   const expected=source.subarray(offset,offset+length);
   const part=new Uint8Array(await slices.header(offset,length));
   assert.deepEqual(Buffer.from(part),expected);
   part.fill(0);
   assert.deepEqual(Buffer.from(await slices.header(offset,length)),expected);
  }
  assert.equal(requests,3,'read each header block once');
  // The initial directory request also contains the thumbnail. Hand out
  // separate storage because the page decoder may patch or transfer it.
  const [thumbnail]=await slices.fetch([{offset:100,length:1024}]);
  assert.deepEqual(Buffer.from(thumbnail),source.subarray(100,1124));
  new Uint8Array(thumbnail).fill(0);
  assert.deepEqual(Buffer.from(await slices.header(100,1024)),source.subarray(100,1124));
  assert.equal(requests,3);
  await assert.rejects(slices.fetch([{offset:100,length:1}],AbortSignal.abort()),{name:'AbortError'});
  await assert.rejects(slices.header(Number.MAX_SAFE_INTEGER,8),/invalid/);

  source=Buffer.alloc(1024*1024+57);
  for(let i=0;i<source.length;i++)source[i]=i%251;
  const grouped=new TiffRangeSource('https://test.invalid/description');
  requests=served=0;
  const pan=new AbortController();
  const first=grouped.header(3,source.length-3,pan.signal);
  const overlap=grouped.header(16380,200000);
  pan.abort();
  await assert.rejects(first,{name:'AbortError'});
  assert.deepEqual(Buffer.from(await overlap),source.subarray(16380,216380));
  assert.deepEqual(Buffer.from(await grouped.header(0,source.length)),source);
  assert.equal(requests,5,'four 256 KiB requests and a final partial block');
  assert.equal(served,source.length,'no overlapping requests');
  // Local File reads share the same batching. A cached block in the middle
  // must split a read without re-reading it or changing the joined pixels.
  const {FileByteSource,HEADER_BLOCK}=await import('../out/media/modules/tiff-byte-source.js');
  const {selectFile,takeRemoteHeader}=await import('../out/media/modules/selected-file.js');
  const file=new File([source],'local.tif');
  const reads=[];
  const slice=file.slice.bind(file);
  file.slice=(from,to)=>{reads.push([from,to]);return slice(from,to);};
  const url='https://test.invalid/image.tif';
  const header=new Uint8Array(source.subarray(0,HEADER_BLOCK));
  selectFile(url,undefined,source.length,undefined,header);
  assert.equal(takeRemoteHeader(url+'?other'),undefined);
  assert.equal(takeRemoteHeader(url).header,header);
  assert.equal(takeRemoteHeader(url),undefined,'only the first open may reuse the probe');
  selectFile(url,undefined,source.length,undefined,header);
  selectFile('blob:local',file);
  assert.equal(takeRemoteHeader(url),undefined,'changing selection discards a pending probe');
  const local=new FileByteSource('blob:local',source.length);
  await local.header(2*HEADER_BLOCK,1);
  assert.deepEqual(Buffer.from(await local.header(11,5*HEADER_BLOCK-11)),source.subarray(11,5*HEADER_BLOCK));
  assert.deepEqual(reads,[[2*HEADER_BLOCK,3*HEADER_BLOCK],[0,2*HEADER_BLOCK],[3*HEADER_BLOCK,5*HEADER_BLOCK]]);
  await local.close();
  selectFile();

  const retry=new TiffRangeSource('https://test.invalid/retry',undefined,[]);
  const serve=global.fetch;
  global.fetch=async()=>new Response('',{status:404});
  await assert.rejects(retry.header(0,65536),/HTTP 404/);
  global.fetch=serve;
  assert.deepEqual(Buffer.from(await retry.header(0,65536)),source.subarray(0,65536),'failed blocks are evicted');
  const codecs = await import('../media/wasm/codec-wasm.js');
  await codecs.default({module_or_path:fs.readFileSync('media/wasm/codec-wasm.wasm')});
  /** Decode with the core module, or the one that has the codec the file needs. */
  const decode=(bytes,page)=>{
   let result;
   try{result=wasm.decode_tiff_page(bytes,page);}catch(error){
    if(!/external-codec/.test(String(error)))throw error;
    result=codecs.decode_tiff_page(bytes,page);
   }
   const out={width:result.width,height:result.height,channels:result.channels,bits:result.bits_per_sample,format:result.sample_format,photometric:result.photometric_interpretation,data:result.take_data_as_f32()};
   result.free();return out;
  };
  // Block positions differ by design; bulky metadata the viewer does not use stays unread.
  const unread=new Set([273,279,324,325,330,700,34377,34665,34675,34853,37724,40965]);
  /** Pages read in ranges must decode to the samples of the complete file. */
  const compareFile=async name=>{
   const file=new Uint8Array(source);let regions=0;
   const tiff=await RangedTiff.open(new TiffRangeSource('https://test.invalid/file',undefined,[]),wasm);
   assert.equal(tiff.chainLength,JSON.parse(wasm.tiff_page_directory(file)).length,name+': pages');
   // The complete file lists pages as stored; a turned page is compared with its samples below.
   const upright=({width,height,blockWidth,blockHeight,...entry})=>({...entry,sides:[width,height].sort(),block:[blockWidth,blockHeight].sort()});
   assert.deepEqual(tiff.pageDirectory.slice(0,tiff.chainLength).map(upright),parsePageDirectory(wasm.tiff_page_directory(file)).map(upright),name+': page kinds');
   for(let page=0;page<Math.min(8,tiff.chainLength);page++) {
    let expected;try{expected=decode(file,page);}catch{continue;}
    const {width,height,kind}=tiff.pageDirectory[page];
    const whole=await tiff.read(page,null);
    assert.deepEqual(decode(whole.bytes,0),expected,`${name}, page ${page}`);regions++;
    const about=await tiff.metadata(page),local=wasm.tiff_strip_metadata_page(file,page);
    assert.equal(about.geoJson,local.geo_json,`${name}, page ${page}: placement`);
    const plain=json=>JSON.parse(json).filter(tag=>!unread.has(tag.tag)&&!unread.has(tag.group));
    assert.deepEqual(plain(about.allTagsJson),plain(local.all_tags_json),`${name}, page ${page}: tags`);
    if(page===0||kind==='overview'&&tiff.pageDirectory[page].parent===0)assert.equal(about.omeXml||'',local.ome_xml||'',name+': OME');
    local.free();
    assert.deepEqual([width,height],[expected.width,expected.height],`${name}, page ${page}: size`);
    if(width*height>4e6)continue;
    for(const [px,py] of [[0,0],[0.45,0.55],[1,1]]) {
     const w=Math.min(37,width),h=Math.min(29,height),x=Math.floor(px*(width-w)),y=Math.floor(py*(height-h));
     const part=await tiff.read(page,{x,y,width:w,height:h});
     assert.ok(part.x<=x&&part.y<=y&&part.x+part.width>=x+w&&part.y+part.height>=y+h);
     const got=decode(part.bytes,0);
     assert.deepEqual([got.width,got.height,got.channels,got.bits,got.format],[part.width,part.height,expected.channels,expected.bits,expected.format],`${name}, page ${page}, ${x},${y}`);
     for(let row=0;row<h;row++)for(let i=0;i<w*got.channels;i++){
      const a=got.data[((y-part.y+row)*part.width+x-part.x)*got.channels+i],b=expected.data[((y+row)*width+x)*got.channels+i];
      if(!Object.is(a,b))assert.fail(`${name}, page ${page}: ${a} instead of ${b} at column ${i}, row ${y+row}`);
     }
     regions++;
    }
   }
   await tiff.close();return regions;
  };
  let compared=0,files=0;
  for(const name of fs.readdirSync('test-samples').filter(name=>/\.tiff?$/i.test(name))) {
   source=fs.readFileSync(path.join('test-samples',name));
   if(source.length>30e6||source.length<16)continue;
   try{wasm.tiff_page_directory(new Uint8Array(source));}catch{continue;}
   const regions=await compareFile(name);if(regions){compared+=regions;files++;}
  }
  assert.ok(files>60,'most TIFF samples are readable in ranges, got '+files);
  source=largeIndexFixture();served=requests=0;
  const load = new AbortController();
  const lazy=await RangedTiff.open(new TiffRangeSource('https://test.invalid/large-index.tif',load.signal),wasm,load.signal);
  assert.equal(lazy.pageDirectory[0].width,512*1024);
  assert.ok(served<=16384,'opening must not fetch either 4 MB tile-index table');
  for(const edge of [0,512*1024-8]){
   const part=await lazy.read(0,{x:edge,y:edge,width:8,height:8});
   assert.ok(decode(part.bytes,0).data.every(value=>value===1234));
  }
  assert.ok(served<2*1024*1024,'fetch only selected index entries and pixel blocks');
  load.abort();
  lazy.setLoadSignal(new AbortController().signal);
  const resumed=await lazy.read(0,{x:0,y:0,width:2,height:2});
  assert.ok(decode(resumed.bytes,0).data.every(value=>value===1234),'a retained TIFF remains usable after a new load signal');
  const before=requests;
  const cancelled=new AbortController();cancelled.abort();
  await assert.rejects(lazy.read(0,{x:0,y:0,width:1,height:1},cancelled.signal),e=>e.name==='AbortError');
  assert.equal(requests,before,'cancelled viewport performs no request');

  // Neighbouring blocks are one request; distant ones are not joined.
  assert.deepEqual(mergeSlices([{offset:900000,length:5},{offset:0,length:10},{offset:14,length:10}]),
   [{offset:0,length:24,members:[1,2]},{offset:900000,length:5,members:[0]}]);

  // A busy server is asked again; a refusal or a cancelled load is not.
  const plainFetch=global.fetch;let failures=0;
  const answer=(status,headers={})=>async(...args)=>{if(failures-->0){return new Response('',{status,headers});}return plainFetch(...args);};
  source=fs.readFileSync('test-samples/house.tif');
  for(const status of [429,500,503]){
   failures=2;global.fetch=answer(status);
   assert.equal((await new TiffRangeSource('https://test.invalid',undefined,[1,1,1]).fetch([{offset:0,length:16}]))[0].byteLength,16);
  }
  failures=9;global.fetch=answer(503);
  await assert.rejects(new TiffRangeSource('https://test.invalid',undefined,[1,1,1]).fetch([{offset:0,length:16}]),/HTTP 503/);
  assert.equal(failures,5,'three repeats, then the error');
  failures=9;global.fetch=answer(403);
  await assert.rejects(new TiffRangeSource('https://test.invalid',undefined,[1,1,1]).fetch([{offset:0,length:16}]),/HTTP 403/);
  assert.equal(failures,8);
  failures=9;global.fetch=answer(503,{'retry-after':'60'});
  const stopped=new AbortController(),waiting=new TiffRangeSource('https://test.invalid',undefined,[1]).fetch([{offset:0,length:16}],stopped.signal);
  setTimeout(()=>stopped.abort(),20);
  await assert.rejects(waiting,e=>e.name==='AbortError');
  global.fetch=plainFetch;
  assert.equal(remoteTileConcurrency(512,512,1),16);
  assert.equal(remoteTileConcurrency(512,512,8),2);
  assert.equal(remoteTileConcurrency(8192,8192,4),1);
  for(const range of ['bytes 0-3/8','bytes 0-3/2','bytes 0-7/8']) {
   global.fetch=async()=>new Response(new Uint8Array(4),{status:206,headers:{'content-range':range}});
   await assert.rejects(new TiffRangeSource('https://test.invalid').header(0,8),/range/i);
  }
  global.fetch=async()=>new Response('ignored range',{status:200});
  await assert.rejects(new TiffRangeSource('https://test.invalid').fetch([{offset:0,length:16}]),/must support byte ranges/);
  global.fetch=async()=>new Response('missing file',{status:404,statusText:'Not Found'});
  await assert.rejects(new TiffRangeSource('https://test.invalid').fetch([{offset:0,length:16}]),/TIFF request failed: HTTP 404 Not Found/);
  await hostReadsRanges(original);
  for(const data of [new Uint8Array(),new Uint8Array([73,73,43,0,4,0,0,0])])assert.throws(()=>wasm.remote_tiff_header(data));
  assert.throws(()=>wasm.remote_tiff_index_values(new Uint8Array(3),2,true));
  assert.throws(()=>wasm.remote_tiff_index_values(new Uint8Array(8).fill(255),8,true));
  const little=wasm.remote_tiff_index_values(new Uint8Array([1,2,3,4]),4,true);
  const big=wasm.remote_tiff_index_values(new Uint8Array([4,3,2,1]),4,false);
  assert.deepEqual(little,big);
  console.log(`✅ ${files} TIFFs decode in ranges as they do whole (${compared} pages and regions); million-entry index stays lazy; retries, cancellation, EOF, endian and concurrency guards passed`);
 } finally {global.fetch=original;}
}
/** What the extension host reads for a page that a server without CORS headers refuses. */
async function hostReadsRanges(fetchOverHttp) {
 const http=require('node:http'),built=path.join(require('node:os').tmpdir(),`remote-range-${process.pid}.cjs`);
 require('esbuild').buildSync({entryPoints:['src/imagePreview/remoteRange.ts'],bundle:true,platform:'node',format:'cjs',outfile:built});
 const {fetchRemoteRange}=require(built);fs.rmSync(built);
 const file=Buffer.from(Array.from({length:100},(_,i)=>i));
 const server=http.createServer((request,response)=>{
  const [,from,to]=/^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
  if(request.url==='/whole'){response.end(file);return;}
  if(request.url==='/busy'){response.writeHead(503,{'retry-after':'7'}).end();return;}
  response.writeHead(206,{'content-range':`bytes ${from}-${Math.min(99,to)}/100`}).end(file.subarray(+from,+to+1));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const refused=global.fetch;global.fetch=fetchOverHttp;
 try{
  const base=`http://127.0.0.1:${server.address().port}`;
  const part=await fetchRemoteRange(base+'/file',90,20);
  assert.deepEqual([part.status,part.contentRange,[...part.bytes]],[206,'bytes 90-99/100',[...file.subarray(90)]]);
  const whole=await fetchRemoteRange(base+'/whole',0,10);
  assert.deepEqual([whole.status,whole.bytes],[200,undefined],'a server without ranges is not downloaded');
  const busy=await fetchRemoteRange(base+'/busy',0,10);
  assert.deepEqual([busy.status,busy.retryAfter],[503,'7']);
  assert.ok((await fetchRemoteRange(base+'/file',-1,10)).error);
  assert.ok((await fetchRemoteRange(base+'/file',0,10,AbortSignal.abort())).error);
 }finally{global.fetch=refused;server.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
