import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import type { NavShopFlagKey } from '../config/navConfig';
import { isUiModeAllowed } from '../config/navConfig';
import { getDefaultHomeRoute, useAuthStore } from '../stores/authStore';
import type { ShopFeatures, UIMode } from '../types/erp';

export const ProtectedRoute: React.FC = () => {
  const { user, mustChangePassword, isInitialized } = useAuthStore();
  const location = useLocation();

  if (!isInitialized) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-3">
          <div className="h-10 w-10 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent" />
          <p className="text-sm font-medium text-slate-600">Restoring secure session...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (mustChangePassword && location.pathname !== '/change-password') {
    return <Navigate to="/change-password" replace />;
  }

  return <Outlet />;
};

export const PublicOnlyRoute: React.FC = () => {
  const { user, shop, mustChangePassword, permissions, isInitialized } = useAuthStore();

  if (!isInitialized) {
    return null;
  }

  if (user) {
    const target = mustChangePassword
      ? '/change-password'
      : user.is_superuser && !shop
      ? '/platform-admin'
      : getDefaultHomeRoute(
          user.role,
          Boolean(user.is_superuser),
          permissions.length > 0,
          shop?.ui_mode ?? 'SIMPLE'
        );
    return <Navigate to={target} replace />;
  }

  return <Outlet />;
};

export const TenantShopGuard: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const user = useAuthStore((s) => s.user);
  const shop = useAuthStore((s) => s.shop);

  if (user?.is_superuser && !shop) {
    return <Navigate to="/platform-admin" replace />;
  }

  return children ? <>{children}</> : <Outlet />;
};

interface PermissionGuardProps {
  permission?: string;
  anyOf?: string[];
  children?: React.ReactNode;
}

export const PermissionGuard: React.FC<PermissionGuardProps> = ({
  permission,
  anyOf,
  children,
}) => {
  const user = useAuthStore((s) => s.user);
  const shop = useAuthStore((s) => s.shop);
  const permissions = useAuthStore((s) => s.permissions);

  if (user?.is_superuser && !shop) {
    return <Navigate to="/platform-admin" replace />;
  }

  let allowed = false;
  if (permission) {
    allowed = permissions.includes(permission);
  } else if (anyOf && anyOf.length > 0) {
    allowed = anyOf.some((p) => permissions.includes(p));
  }

  if (!allowed) {
    return <Navigate to="/forbidden" replace />;
  }

  return children ? <>{children}</> : <Outlet />;
};

interface FeatureGuardProps {
  feature: keyof ShopFeatures;
  children?: React.ReactNode;
}

export const FeatureGuard: React.FC<FeatureGuardProps> = ({ feature, children }) => {
  const user = useAuthStore((s) => s.user);
  const shop = useAuthStore((s) => s.shop);

  if (user?.is_superuser && !shop) {
    return <Navigate to="/platform-admin" replace />;
  }

  if (!shop?.features?.[feature]) {
    return <Navigate to="/forbidden" replace />;
  }

  return children ? <>{children}</> : <Outlet />;
};

export const SuperUserGuard: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const user = useAuthStore((s) => s.user);

  if (!user?.is_superuser) {
    return <Navigate to="/forbidden" replace />;
  }

  return children ? <>{children}</> : <Outlet />;
};

interface ModeGuardProps {
  minMode: UIMode;
  children?: React.ReactNode;
}

export const ModeGuard: React.FC<ModeGuardProps> = ({ minMode, children }) => {
  const user = useAuthStore((s) => s.user);
  const shop = useAuthStore((s) => s.shop);
  const permissions = useAuthStore((s) => s.permissions);

  if (!shop) {
    return children ? <>{children}</> : <Outlet />;
  }

  if (!isUiModeAllowed(shop.ui_mode, minMode)) {
    const fallback = getDefaultHomeRoute(
      user?.role,
      Boolean(user?.is_superuser),
      permissions.length > 0,
      shop.ui_mode ?? 'SIMPLE'
    );
    return <Navigate to={fallback} replace />;
  }

  return children ? <>{children}</> : <Outlet />;
};

interface ShopFlagGuardProps {
  flag: NavShopFlagKey;
  children?: React.ReactNode;
}

export const ShopFlagGuard: React.FC<ShopFlagGuardProps> = ({ flag, children }) => {
  const user = useAuthStore((s) => s.user);
  const shop = useAuthStore((s) => s.shop);

  if (user?.is_superuser && !shop) {
    return <Navigate to="/platform-admin" replace />;
  }

  if (!shop?.[flag]) {
    return <Navigate to="/forbidden" replace />;
  }

  return children ? <>{children}</> : <Outlet />;
};
