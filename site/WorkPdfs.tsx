import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import * as db from './Database'
import type { PdfFileRecord } from './Database'
import { showToast } from './Toast'

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// PDFs attached to this Work: list, open in the reader, upload by
// picker or drag-and-drop. Uploading bytes already stored links the
// existing file instead of duplicating it (server dedupes by hash).
function WorkPdfs({ workId }: { workId: string }) {
  const [pdfs, setPdfs] = useState<PdfFileRecord[]>([])
  const [loaded, setLoaded] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const load = useCallback(async () => {
    try {
      setPdfs(await db.listPdfsForWork(workId))
    } catch {
      // Toasted by the Database interceptor; empty list is the
      // failure mode, upload still works.
      setPdfs([])
    } finally {
      setLoaded(true)
    }
  }, [workId])

  useEffect(() => {
    void load()
  }, [load])

  const upload = async (files: FileList | File[]) => {
    const pdfFiles = Array.from(files).filter(
      file =>
        file.type === 'application/pdf' ||
        file.name.toLowerCase().endsWith('.pdf'),
    )
    if (pdfFiles.length === 0) {
      showToast({ kind: 'error', message: 'That is not a PDF.' })
      return
    }
    setUploading(true)
    try {
      for (const file of pdfFiles) {
        const { existed } = await db.uploadPdf(workId, file)
        showToast({
          kind: 'success',
          message: existed
            ? 'That PDF was already stored; linked to this work.'
            : `Added ${file.name}.`,
        })
      }
      await load()
    } catch {
      // Toasted by the Database interceptor.
    } finally {
      setUploading(false)
    }
  }

  const remove = async (pdf: PdfFileRecord) => {
    if (
      !window.confirm(
        `Remove ${pdf.filename} from Commonplace? Highlight notes are kept.`,
      )
    ) {
      return
    }
    try {
      await db.deletePdf(pdf._id)
      setPdfs(prev => prev.filter(p => p._id !== pdf._id))
    } catch {
      // Toasted by the Database interceptor.
    }
  }

  if (!loaded) return null
  return (
    <div className="work-pdfs">
      {pdfs.length > 0 ? (
        <ul className="work-pdfs-list">
          {pdfs.map(pdf => (
            <li key={pdf._id} className="work-pdfs-row">
              <Link className="button compact" to={`/pdf/${pdf._id}`}>
                Read PDF
              </Link>
              <span>{pdf.filename}</span>
              <span className="work-pdfs-meta">
                {[
                  pdf.pageCount ? `${pdf.pageCount} pages` : null,
                  formatSize(pdf.size),
                  pdf.highlightCount
                    ? `${pdf.highlightCount} highlight${pdf.highlightCount === 1 ? '' : 's'}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <button
                className="button compact"
                onClick={() => void remove(pdf)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div
        className={'work-pdfs-drop' + (dragging ? ' dragging' : '')}
        onDragOver={event => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => {
          event.preventDefault()
          setDragging(false)
          void upload(event.dataTransfer.files)
        }}
      >
        <button
          className="button compact"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
        >
          {uploading ? 'Uploading…' : 'Add PDF'}
        </button>
        <span>or drop a PDF here</span>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          hidden
          aria-label="Upload PDF"
          onChange={event => {
            if (event.target.files) void upload(event.target.files)
            event.target.value = ''
          }}
        />
      </div>
    </div>
  )
}

export default WorkPdfs
