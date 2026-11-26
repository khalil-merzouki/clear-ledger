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
import { formatDate, formatMoney, formatTime } from './deposits'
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
      <>
        <button
          className="deposit-id"
          onClick={(event) => {
            event.stopPropagation()
            table.options.meta?.open(row.original)
          }}
        >
          {row.original.instructions.reference}
        </button>
        <span className="cell-sub">{row.original.orderReference}</span>
      </>
    ),
  },
  {
    id: 'customer',
    accessorKey: 'customerReference',
    header: 'Customer',
    cell: ({ row }) => (
      <div className="customer-cell">
        <span
          aria-hidden="true"
          className={`customer-avatar avatar-${row.original.customerReference.length % 5}`}
        >
          {row.original.customerReference.slice(0, 2).toUpperCase()}
        </span>
        <span>{row.original.customerReference}</span>
      </div>
    ),
  },
  {
    accessorKey: 'amount',
    header: 'Expected amount',
    cell: ({ row }) => {
      const { amount, currency } = row.original
      return (
        <>
          <strong className="money">{formatMoney(amount, currency)}</strong>
          <span className="cell-sub">{currency}</span>
        </>
      )
    },
  },
  {
    accessorKey: 'state',
    header: 'Status',
    cell: ({ row }) => {
      const { state, reviewReady } = row.original
      const cue = state === 'created' && reviewReady ? 'Proof review' : null
      return (
        <>
          <Status state={state} />
          {cue && <span className="cell-sub review-cue">{cue}</span>}
        </>
      )
    },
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
    id: 'open',
    enableSorting: false,
    cell: () => <ChevronRight size={16} aria-hidden="true" />,
  },
]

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
                      ) : (
                        <span className="sr-only">Open details</span>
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
