import { useEffect, useRef, useState } from 'react'
import { Clock3, Flag, Inbox, LoaderCircle, ScanSearch } from 'lucide-react'
import {
  getCoreRowModel,
  useReactTable,
  type SortingState,
} from '@tanstack/react-table'
import { PageHeading } from '../../shared/PageHeading'
import { api, message } from '../user-management/api'
import { DepositDetail } from './DepositDetail'
import { Filters, initialFilters, type DepositFilters } from './DepositFilters'
import { columns, DepositTable } from './DepositTable'
import { depositsSchema } from './deposit-schema'
import { useDepositUpdates } from './deposit-store'
import { queues, type Queue } from './deposits'

const queueIcons = {
  all: Inbox,
  review: ScanSearch,
  waiting: Clock3,
  claims: Flag,
}
const initialCounts = { all: 0, review: 0, waiting: 0, claims: 0 }

function filterParams(filters: DepositFilters) {
  const since = new Date()
  since.setUTCDate(since.getUTCDate() - Number(filters.period) + 1)
  return Object.entries({
    reference: filters.search.trim(),
    status: filters.status,
    currency: filters.currency,
    from:
      filters.from || (filters.period ? since.toISOString().slice(0, 10) : ''),
    through: filters.to,
    minAmount: filters.min,
    maxAmount: filters.max,
  }).filter(([, value]) => value)
}

export function DepositWorkspace({ page }: { page: 'deposits' | 'claims' }) {
  const [queue, setQueue] = useState<Queue>('all')
  const [filters, setFilters] = useState(initialFilters)
  const [sorting, setSorting] = useState<SortingState>([
    { id: 'createdAt', desc: true },
  ])
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 8 })
  const [selected, setSelected] = useState<string | null>(null)
  const [listing, setListing] = useState<
    ReturnType<typeof depositsSchema.parse>
  >({ items: [], total: 0, hasNext: false, counts: initialCounts })
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const { change, setCount, invalidate } = useDepositUpdates()
  const activeQueue = page === 'deposits' ? queue : 'claims'
  const hasFilters = Object.values(filters).some(Boolean)

  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({
      queue: activeQueue,
      page: String(pagination.pageIndex + 1),
      limit: String(pagination.pageSize),
      sort: sorting[0]?.id ?? 'createdAt',
      direction: sorting[0]?.desc === false ? 'asc' : 'desc',
    })
    for (const [key, value] of filterParams(filters)) params.set(key, value)
    const timer = window.setTimeout(() => {
      api('operations/deposits?' + params, {
        schema: depositsSchema,
        signal: controller.signal,
      })
        .then((next) => {
          setError('')
          setLoaded(true)
          setRefreshing(false)
          setListing(next)
          setCount(next.counts.review)
        })
        .catch((failure) => {
          if (!controller.signal.aborted) {
            setError(message(failure))
            setLoaded(true)
            setRefreshing(false)
          }
        })
    }, 120)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [
    activeQueue,
    change,
    filters,
    pagination.pageIndex,
    pagination.pageSize,
    setCount,
    sorting,
  ])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (
        event.key !== '/' ||
        selected ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (event.target instanceof Element &&
          event.target.closest('input, textarea, select, [contenteditable]'))
      )
        return
      event.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [selected])

  const table = useReactTable({
    data: listing.items,
    columns,
    state: { sorting, pagination },
    onSortingChange: (value) => {
      setSorting(value)
      setPagination((current) => ({ ...current, pageIndex: 0 }))
    },
    onPaginationChange: setPagination,
    manualPagination: true,
    manualSorting: true,
    rowCount: listing.total,
    getRowId: (row) => row.id,
    getCoreRowModel: getCoreRowModel(),
    meta: { open: (row) => setSelected(row.id) },
  })
  const index = listing.items.findIndex(({ id }) => id === selected)

  const selectQueue = (next: Queue) => {
    setQueue(next)
    setFilters((current) => ({ ...current, status: '' }))
    table.setPageIndex(0)
  }
  return (
    <>
      <PageHeading
        title={page === 'deposits' ? 'Deposits' : 'Recovery'}
        description={
          page === 'deposits'
            ? 'Monitor bank transfers, review proofs, and resolve exceptions.'
            : 'Follow up on provisionally accepted deposits awaiting bank receipt.'
        }
      />
      {page === 'deposits' && (
        <div className="queue-buttons" aria-label="Deposit queues">
          {(Object.keys(queues) as Queue[]).map((key) => {
            const Icon = queueIcons[key]
            return (
              <button
                key={key}
                className={`queue-button queue-${key}`}
                aria-pressed={queue === key}
                onClick={() => selectQueue(key)}
              >
                <span className="queue-icon">
                  <Icon size={19} />
                </span>
                <span className="queue-copy">
                  <strong>{queues[key].label}</strong>
                  <small>{queues[key].description}</small>
                </span>
                <span className="queue-number">{listing.counts[key]}</span>
              </button>
            )
          })}
        </div>
      )}
      <section className="table-panel" aria-label={queues[activeQueue].label}>
        <div className="panel-heading">
          <div>
            <h2>{queues[activeQueue].label}</h2>
            <span>{listing.total}</span>
          </div>
          <button
            className="text-button"
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={() => {
              setError('')
              setRefreshing(true)
              invalidate()
            }}
          >
            {refreshing && (
              <LoaderCircle
                className="refresh-spinner"
                size={15}
                aria-hidden="true"
              />
            )}
            {refreshing ? 'Refreshing deposits…' : 'Refresh deposits'}
          </button>
        </div>
        <Filters
          filters={filters}
          searchRef={searchRef}
          clear={() => {
            setFilters(initialFilters)
            table.setPageIndex(0)
          }}
          update={(key, value) => {
            setFilters((current) => ({ ...current, [key]: value }))
            table.setPageIndex(0)
          }}
        />
        {error ? (
          <p className="identity-panel error" role="alert">
            {error}
          </p>
        ) : loaded ? (
          <DepositTable
            table={table}
            hasFilters={hasFilters}
            total={listing.total}
          />
        ) : (
          <p className="identity-panel" role="status">
            Loading deposits…
          </p>
        )}
      </section>
      {selected && (
        <DepositDetail
          key={selected}
          id={selected}
          onClose={() => setSelected(null)}
          previous={
            index > 0
              ? () => setSelected(listing.items[index - 1].id)
              : undefined
          }
          next={
            index >= 0 && index < listing.items.length - 1
              ? () => setSelected(listing.items[index + 1].id)
              : undefined
          }
        />
      )}
    </>
  )
}
