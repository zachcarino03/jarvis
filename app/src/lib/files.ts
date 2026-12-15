// Getting files ready to send to Jarvis: photos are shrunk (big phone photos are
// slow and costly to send), PDFs and text files are sent as they are.
export type Attachment = { name: string; type: string; data: string; preview?: string; size: number };

const MAX_SIDE = 2000;

function toBase64(buf: ArrayBuffer) {
    let s = "";
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
}

async function shrinkImage(file: File): Promise<{ type: string; data: string; preview: string }> {
    let bmp: ImageBitmap;
    try { bmp = await createImageBitmap(file); }
    catch { throw new Error(`${file.name}: this browser can't open that photo. If it's HEIC (iPhone), export it as JPG or take a screenshot of it.`); }
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    const url = c.toDataURL("image/jpeg", 0.88);
    return { type: "image/jpeg", data: url.split(",")[1], preview: url };
}

export async function readFile(file: File): Promise<Attachment> {
    const isImage = /^image\//.test(file.type) || /\.(heic|heif)$/i.test(file.name);
    if (isImage) {
        if (file.type === "image/gif") return { name: file.name, type: file.type, data: toBase64(await file.arrayBuffer()), size: file.size };
        const img = await shrinkImage(file);
        return { name: file.name, size: file.size, ...img };
    }
    const okText = /^text\//.test(file.type) || /\.(txt|md|csv|ics|json)$/i.test(file.name);
    if (file.type !== "application/pdf" && !okText) throw new Error(`${file.name}: I can read photos, PDFs and text files.`);
    if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} is over 20 MB.`);
    return { name: file.name, type: file.type || "text/plain", data: toBase64(await file.arrayBuffer()), size: file.size };
}
