const assetRoot = '/assets/ocr';
let library;

function loadLibrary() {
  library ??= new Promise((resolve,reject)=>{
    const script = document.createElement('script');
    script.src = assetRoot+'/tesseract.min.js';
    script.onload = ()=>resolve(window.Tesseract);
    script.onerror = ()=>{
      script.remove();
      library = null;
      reject(new Error('Chưa tải được công cụ quét. Vui lòng thử lại.'));
    };
    document.head.append(script);
  });
  return library;
}

async function prepareImage(file) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size>10*1024*1024) {
    throw new Error('Chọn ảnh JPG, PNG hoặc WebP tối đa 10 MB.');
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(()=>{throw new Error('Không đọc được ảnh đã chọn.');});
    const {naturalWidth:width,naturalHeight:height} = image;
    if (width*height>40_000_000 || !width || !height) throw new Error('Ảnh quá lớn hoặc không hợp lệ. Hãy cắt bớt ảnh rồi thử lại.');
    const scale = Math.min(1,2500/Math.max(width,height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1,Math.round(width*scale));
    canvas.height = Math.max(1,Math.round(height*scale));
    const context = canvas.getContext('2d',{alpha:false});
    context.fillStyle = 'white';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function readTransactionImage(file,{signal,progress}) {
  let worker, finished=false, onAbort;
  const cancellation = new Promise((_,reject)=>{
    onAbort = ()=>reject(new DOMException('Đã hủy quét.','AbortError'));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort',onAbort,{once:true});
  });
  let timer;
  const timeout = new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('Quét quá lâu. Thử ảnh nhỏ hơn hoặc nhập tay.')),90_000);
  });
  const work = (async()=>{
    const canvas = await prepareImage(file);
    if (finished) return;
    const tesseract = await loadLibrary();
    if (finished) return;
    let rejectWorker;
    const workerError = new Promise((_,reject)=>{rejectWorker=reject;});
    const initializing = tesseract.createWorker(['vie','eng'],1,{
      workerPath:assetRoot+'/worker.min.js',
      corePath:assetRoot+'/core',
      langPath:assetRoot+'/lang',
      workerBlobURL:false,
      logger:({status,progress:value})=>{
        if (!finished && status==='recognizing text') progress(Math.round(value*100));
      },
      errorHandler:()=>rejectWorker(new Error('Không đọc được chữ trong ảnh. Vui lòng thử ảnh rõ hơn.')),
    }).then(created=>{
      if (finished) created.terminate().catch(()=>{});
      else worker=created;
      return created;
    });
    await Promise.race([initializing,workerError]);
    if (finished) return;
    const {data} = await Promise.race([worker.recognize(canvas),workerError]);
    return data.text;
  })();
  try {
    return await Promise.race([work,cancellation,timeout]);
  } finally {
    finished=true;
    clearTimeout(timer);
    signal.removeEventListener('abort',onAbort);
    if (worker) await worker.terminate().catch(()=>{});
  }
}
