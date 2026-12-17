// Worker thread for extractPdfTextBounded: the PDF comes in as workerData and
// its text goes back as one message.
import { parentPort, workerData } from 'node:worker_threads'
import { extractPdfText } from './file-text.ts'

parentPort?.postMessage(extractPdfText(Buffer.from(workerData as Uint8Array)))
