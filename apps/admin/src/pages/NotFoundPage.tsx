import { Link } from 'react-router';

export function NotFoundPage() {
  return (
    <div className="py-20 text-center">
      <p className="text-lg font-medium">Page not found</p>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
        It may not exist, or your role may not have access to it.
      </p>
      <Link to="/" className="mt-4 inline-block text-sm font-medium text-indigo-600 hover:underline dark:text-indigo-400">
        Go to the dashboard
      </Link>
    </div>
  );
}
