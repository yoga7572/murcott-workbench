/** The page's body when there is nothing to list. */
export function TasksPageMessage({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <p role="status" className="max-w-md text-center text-sm text-muted-foreground">
        {children}
      </p>
    </div>
  )
}
