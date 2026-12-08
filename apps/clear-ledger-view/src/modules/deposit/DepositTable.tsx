import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Search,
} from 'lucide-react'
import {
  flexRender,
  type ColumnDef,
  type RowData,
  type Table,
} from '@tanstack/react-table'
import type { Deposit } from './deposit-schema'
import { formatDate, formatTableMoney, formatTime } from './deposits'
import { Status } from './DepositDetail'

declare module '@tanstack/react-table' {
  interface TableMeta<TData extends RowData> {
    open: (row: TData) => void
  }
}

export const columns: ColumnDef<Deposit>[] = [
  {
    accessorKey: 'id',
    header: 'Deposit ID',
    cell: ({ row, table }) => (
      <span className="full-reference-tooltip" data-tooltip={row.original.id}>
        <button
          className="deposit-id"
          aria-label={`Open deposit ${row.original.id}`}
          onClick={(event) => {
            event.stopPropagation()
            table.options.meta?.open(row.original)
          }}
        >
          {row.original.id.length > 12
            ? `${row.original.id.slice(0, 12)}...`
            : row.original.id}
        </button>
      </span>
    ),
  },
  {
    accessorKey: 'state',
    header: 'Status',
    cell: ({ row }) => (
      <>
        <Status state={row.original.state} />
        {row.original.state === 'created' && row.original.reviewReady && (
          <span className="cell-sub review-cue">Proof review</span>
        )}
      </>
    ),
  },
  {
    accessorKey: 'amount',
    header: 'Amount',
    cell: ({ row }) => {
      const { amount, currency } = row.original
      return (
        <>
          <strong className="money">
            {formatTableMoney(amount, currency)}
          </strong>
          <span className="cell-sub">{currency}</span>
        </>
      )
    },
  },
  {
    id: 'customer',
    accessorKey: 'customerReference',
    header: 'Customer reference',
    cell: ({ row }) => (
      <div className="customer-cell">
        <span
          className="full-reference-tooltip"
          data-tooltip={row.original.customerReference}
        >
          <span aria-hidden="true">
            {row.original.customerReference.length > 12
              ? `${row.original.customerReference.slice(0, 12)}...`
              : row.original.customerReference}
          </span>
          <span className="sr-only">{row.original.customerReference}</span>
        </span>
      </div>
    ),
  },
  {
    accessorFn: (deposit) => deposit.instructions.label,
    id: 'account',
    header: 'Receiving account',
    cell: ({ row }) => {
      const account = row.original.instructions
      return (
        <>
          <span className="account-name">
            {account.label ?? 'Receiving account'}
          </span>
          <span className="cell-sub">
            {account.bic} · {account.iban.slice(-4)}
          </span>
        </>
      )
    },
  },
  {
    accessorKey: 'createdAt',
    header: 'Created',
    cell: ({ row }) => (
      <>
        <span>{formatDate(row.original.createdAt)}</span>
        <span className="cell-sub">{formatTime(row.original.createdAt)}</span>
      </>
    ),
  },
  {
    accessorKey: 'lastUpdatedAt',
    header: 'Last updated',
    enableSorting: false,
    cell: ({ row }) => {
      const timestamp = row.original.lastUpdatedAt ?? row.original.createdAt
      return (
        <>
          <span>{formatDate(timestamp)}</span>
          <span className="cell-sub">{formatTime(timestamp)}</span>
        </>
      )
    },
  },
  {
    accessorKey: 'lastUpdatedBy',
    header: 'Last updated by',
    enableSorting: false,
    cell: ({ row }) => <span>{actorLabel(row.original.lastUpdatedBy)}</span>,
  },
  {
    id: 'open',
    enableSorting: false,
    cell: () => <ChevronRight size={16} aria-hidden="true" />,
  },
]

function actorLabel(actor?: string) {
  if (!actor) return 'System'
  if (actor.startsWith('api:')) return 'Merchant API'
  if (actor === 'proof-assessment') return 'Proof assessment bot'
  if (actor.includes('@')) return actor
  return 'System'
}

export function DepositTable({
  table,
  hasFilters,
  total,
}: {
  table: Table<Deposit>
  hasFilters: boolean
  total: number
}) {
  const currentRows = table.getRowModel().rows
  const { pageIndex, pageSize } = table.getState().pagination
  const first = pageIndex * pageSize + 1
  return (
    <>
      <div className="table-scroll">
        <table className="deposit-table" aria-label="Deposits">
          <thead>
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                {group.headers.map((header) => {
                  const sorted = header.column.getIsSorted()
                  const Icon =
                    sorted === 'asc'
                      ? ArrowUp
                      : sorted === 'desc'
                        ? ArrowDown
                        : ChevronsUpDown
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      className={`col-${header.column.id}`}
                      aria-sort={
                        sorted
                          ? sorted === 'asc'
                            ? 'ascending'
                            : 'descending'
                          : undefined
                      }
                    >
                      {header.column.getCanSort() ? (
                        <button
                          onClick={header.column.getToggleSortingHandler()}
                        >
                          {flexRender(
                            header.column.columnDef.header,
                            header.getContext(),
                          )}
                          <Icon size={13} />
                        </button>
                      ) : header.column.id === 'open' ? (
                        <span className="sr-only">Open details</span>
                      ) : (
                        flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )
                      )}
                    </th>
                  )
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {currentRows.map((row) => (
              <tr
                key={row.id}
                onClick={(event) => {
                  event.currentTarget
                    .querySelector<HTMLButtonElement>('.deposit-id')
                    ?.focus({ preventScroll: true })
                  table.options.meta?.open(row.original)
                }}
              >
                {row.getVisibleCells().map((cell) => (
                  <td className={`col-${cell.column.id}`} key={cell.id}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!total && (
        <div className="empty">
          <span>
            <Search size={22} />
          </span>
          <h3>No deposits found</h3>
          <p>
            {hasFilters
              ? 'Try changing the search or filters.'
              : 'This queue has no deposits.'}
          </p>
        </div>
      )}
      <footer className="table-footer">
        <span aria-live="polite">
          {total
            ? `Showing ${first}–${first + currentRows.length - 1} of ${total} deposits`
            : '0 deposits'}
        </span>
        <div className="pagination" aria-label="Deposit pages">
          <button
            className="icon-button"
            aria-label="Previous page"
            disabled={!table.getCanPreviousPage()}
            onClick={() => table.previousPage()}
          >
            <ChevronLeft size={17} />
          </button>
          {Array.from(
            { length: Math.min(table.getPageCount(), 5) },
            (_, index) =>
              Math.max(0, Math.min(pageIndex - 2, table.getPageCount() - 5)) +
              index,
          ).map((page) => (
            <button
              key={page}
              className="page-number"
              aria-label={`Page ${page + 1}`}
              aria-current={pageIndex === page ? 'page' : undefined}
              onClick={() => table.setPageIndex(page)}
            >
              {page + 1}
            </button>
          ))}
          <button
            className="icon-button"
            aria-label="Next page"
            disabled={!table.getCanNextPage()}
            onClick={() => table.nextPage()}
          >
            <ChevronRight size={17} />
          </button>
        </div>
      </footer>
    </>
  )
}
