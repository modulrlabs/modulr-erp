from datetime import timedelta

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Count, Prefetch, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import generics, permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import InvalidToken, TokenError
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import TokenObtainPairView

from .audit import log_audit_event
from .authentication import clear_refresh_cookie, enforce_cookie_csrf, set_refresh_cookie
from .filters import AuditLogFilter
from .mixins import ShopScopedViewSetMixin
from .models import AuditLog, PosDevice, PromoCoupon, Shop, ShopSettings, User
from .onboarding_templates import get_template, list_templates
from .permissions import (
    EnforcePasswordChange,
    HasActiveSubscription,
    HasPermission,
    IsPlatformSuperAdmin,
    IsShopOwner,
    IsShopOwnerOrManager,
)
from .rbac import ROLE_HIERARCHY, get_request_permissions
from .serializers import (
    AuditLogSerializer,
    ChangePasswordSerializer,
    CustomTokenObtainPairSerializer,
    LoginResponseSerializer,
    ManagerApprovalPinSerializer,
    OnboardingApplySerializer,
    PlatformShopSerializer,
    PlatformShopSubscriptionUpdateSerializer,
    PosDeviceRegisterSerializer,
    PosDeviceSerializer,
    ShopRegisterSerializer,
    ShopSerializer,
    ShopSettingsSerializer,
    StaffCreateSerializer,
    StaffSerializer,
    StaffUpdateSerializer,
    SubmitSubscriptionPaymentSerializer,
    UserLanguageSerializer,
    UserMeSerializer,
)
from .staff_utils import (
    blacklist_user_refresh_tokens,
    generate_staff_username,
    generate_temp_password,
)


class PublicPromoStatusView(APIView):
    """
    Public endpoint checking promotional coupon validity and remaining spots:
    GET /api/public/promo-status/?code=FOUNDER50
    """
    permission_classes = [permissions.AllowAny]

    @extend_schema(summary="Check promotional coupon validity and remaining cap")
    def get(self, request, *args, **kwargs):
        code = (request.query_params.get('code') or 'FOUNDER50').strip().upper()
        if not code:
            return Response(
                {
                    'code': '',
                    'valid': False,
                    'discount_percent': 0,
                    'duration_months': 0,
                    'max_redemptions': 0,
                    'redeemed_count': 0,
                    'spots_remaining': 0,
                    'message': 'Please enter a promo code.',
                },
                status=status.HTTP_200_OK,
            )

        coupon = PromoCoupon.objects.filter(code__iexact=code).first()
        if not coupon:
            return Response(
                {
                    'code': code,
                    'valid': False,
                    'discount_percent': 0,
                    'duration_months': 0,
                    'max_redemptions': 0,
                    'redeemed_count': 0,
                    'spots_remaining': 0,
                    'message': 'Invalid promo code.',
                },
                status=status.HTTP_200_OK,
            )

        is_valid = coupon.is_valid
        if is_valid:
            msg = (
                f"{coupon.discount_percent}% OFF for your first "
                f"{coupon.duration_months} months!"
            )
        elif coupon.redeemed_count >= coupon.max_redemptions:
            msg = "All 50 Founders Launch Offer spots have been claimed."
        else:
            msg = "This promo code is currently inactive."

        return Response(
            {
                'code': coupon.code,
                'valid': is_valid,
                'discount_percent': coupon.discount_percent,
                'duration_months': coupon.duration_months,
                'max_redemptions': coupon.max_redemptions,
                'redeemed_count': coupon.redeemed_count,
                'spots_remaining': coupon.spots_remaining,
                'message': msg,
            },
            status=status.HTTP_200_OK,
        )


class RegisterView(APIView):
    """
    Endpoint for public shop registration: POST /api/auth/register/

    WHY:
    Publicly accessible so new shop owners can onboard.
    Sets the refresh token in an httpOnly cookie, and conditionally includes
    the refresh token in the response body based on settings.AUTH_REFRESH_IN_BODY.
    """
    permission_classes = [permissions.AllowAny]
    throttle_scope = 'register'

    @extend_schema(
        request=ShopRegisterSerializer,
        responses={201: ShopRegisterSerializer},
        summary="Register a new Shop & Owner account"
    )
    def post(self, request, *args, **kwargs):
        serializer = ShopRegisterSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()

        # Generate JWT tokens immediately
        refresh = RefreshToken.for_user(user)
        refresh['username'] = user.username
        refresh['role'] = user.role
        refresh['shop_id'] = user.shop.id if user.shop else None
        refresh['shop_name'] = user.shop.name if user.shop else None

        tokens_data = {
            "access": str(refresh.access_token),
        }
        if getattr(settings, 'AUTH_REFRESH_IN_BODY', False):
            tokens_data["refresh"] = str(refresh)

        response_data = {
            "message": "Shop and owner account registered successfully.",
            "tokens": tokens_data,
            "user": {
                "id": user.id,
                "public_id": str(user.public_id),
                "username": user.username,
                "email": user.email,
                "role": user.role,
                "is_superuser": bool(user.is_superuser),
            },
            "shop": ShopSerializer(user.shop).data if user.shop else None,
        }
        response = Response(response_data, status=status.HTTP_201_CREATED)
        set_refresh_cookie(response, refresh)
        return response


class CustomTokenObtainPairView(TokenObtainPairView):
    """
    Endpoint for user login: POST /api/auth/login/

    WHY:
    Authenticates credentials, attaches the refresh token into an httpOnly cookie,
    and strips the refresh token from the JSON body unless AUTH_REFRESH_IN_BODY is enabled.
    """
    permission_classes = [permissions.AllowAny]
    serializer_class = CustomTokenObtainPairSerializer
    throttle_scope = 'login'

    @extend_schema(responses={200: LoginResponseSerializer}, summary="Authenticate user and return JWT + permissions")
    def post(self, request, *args, **kwargs):
        response = super().post(request, *args, **kwargs)
        if response.status_code == status.HTTP_200_OK:
            refresh_token = response.data.get('refresh')
            if refresh_token:
                set_refresh_cookie(response, refresh_token)
                if not getattr(settings, 'AUTH_REFRESH_IN_BODY', False):
                    response.data.pop('refresh', None)

            # Record audit event for successful login
            username = request.data.get('username')
            user = User.objects.filter(username=username).first()
            if user:
                log_audit_event(
                    action='LOGIN_SUCCESS',
                    target_model='User',
                    target_id=str(getattr(user, 'public_id', user.pk)),
                    shop=user.shop,
                    actor=user,
                    actor_username=user.username,
                    after_state={'username': user.username, 'role': user.role},
                )
        return response


class CookieTokenRefreshView(APIView):
    """
    Endpoint for token rotation: POST /api/auth/token/refresh/

    WHY:
    1. Calls enforce_cookie_csrf to protect against CSRF attacks.
    2. Reads refresh token from secure httpOnly cookie (with fallback if enabled).
    3. Verifies user and tenant active status.
    4. Blacklists previous refresh token (preventing replay attacks).
    5. Issues new rotated access + refresh tokens and sets updated cookie.
    """
    permission_classes = [permissions.AllowAny]

    @extend_schema(
        summary="Rotate JWT access & refresh tokens",
        responses={200: dict, 401: dict, 403: dict}
    )
    def post(self, request, *args, **kwargs):
        # 1. Enforce CSRF validation
        enforce_cookie_csrf(request)

        # 2. Extract refresh token from cookie or payload
        raw_refresh = request.COOKIES.get(settings.AUTH_REFRESH_COOKIE_NAME)
        if not raw_refresh and getattr(settings, 'AUTH_REFRESH_IN_BODY', False):
            raw_refresh = request.data.get('refresh')

        if not raw_refresh:
            response = Response(
                {"detail": "Refresh token not provided in cookie or payload."},
                status=status.HTTP_401_UNAUTHORIZED
            )
            clear_refresh_cookie(response)
            return response

        # 3. Validate token and user/shop active status
        try:
            token = RefreshToken(raw_refresh)
            user_id = token.get('user_id')
            user = User.objects.select_related('shop').filter(id=user_id).first()

            if not user or not user.is_active:
                response = Response(
                    {"detail": "User account is inactive or not found."},
                    status=status.HTTP_401_UNAUTHORIZED
                )
                clear_refresh_cookie(response)
                return response

            if user.shop and not user.shop.is_active:
                response = Response(
                    {"detail": "Shop account is inactive or suspended."},
                    status=status.HTTP_401_UNAUTHORIZED
                )
                clear_refresh_cookie(response)
                return response

            # 4. Blacklist the old refresh token
            token.blacklist()

            # 5. Issue new rotated refresh token
            new_refresh = RefreshToken.for_user(user)
            new_refresh['username'] = user.username
            new_refresh['role'] = user.role
            new_refresh['shop_id'] = user.shop.id if user.shop else None
            new_refresh['shop_name'] = user.shop.name if user.shop else None

            data = {
                "access": str(new_refresh.access_token),
            }
            if getattr(settings, 'AUTH_REFRESH_IN_BODY', False):
                data["refresh"] = str(new_refresh)

            response = Response(data, status=status.HTTP_200_OK)
            set_refresh_cookie(response, new_refresh)
            return response

        except (TokenError, InvalidToken) as e:
            response = Response(
                {"detail": str(e)},
                status=status.HTTP_401_UNAUTHORIZED
            )
            clear_refresh_cookie(response)
            return response


class LogoutView(APIView):
    """
    Endpoint for user logout: POST /api/auth/logout/

    WHY:
    Enforces CSRF check, blacklists the refresh token so it cannot be used again,
    and instructs the browser to delete the httpOnly cookie.
    """
    permission_classes = [permissions.AllowAny]

    @extend_schema(
        summary="Logout user and clear auth cookies",
        responses={200: dict, 403: dict}
    )
    def post(self, request, *args, **kwargs):
        # 1. Enforce CSRF validation
        enforce_cookie_csrf(request)

        # 2. Retrieve refresh token and blacklist
        raw_refresh = request.COOKIES.get(settings.AUTH_REFRESH_COOKIE_NAME)
        if not raw_refresh and getattr(settings, 'AUTH_REFRESH_IN_BODY', False):
            raw_refresh = request.data.get('refresh')

        user = None
        if raw_refresh:
            try:
                token = RefreshToken(raw_refresh)
                user_id = token.get('user_id')
                user = User.objects.filter(id=user_id).first()
                token.blacklist()
            except (TokenError, InvalidToken):
                pass  # Ignore if token was already blacklisted or invalid

        if not user and request.user and request.user.is_authenticated:
            user = request.user

        log_audit_event(
            action='LOGOUT',
            target_model='User',
            target_id=str(getattr(user, 'public_id', user.pk)) if user else '',
            shop=getattr(user, 'shop', None),
            actor=user,
            actor_username=getattr(user, 'username', ''),
            after_state={'status': 'LOGGED_OUT'},
        )

        response = Response({"message": "Successfully logged out."}, status=status.HTTP_200_OK)
        clear_refresh_cookie(response)
        return response


class AuditLogViewSet(ShopScopedViewSetMixin, viewsets.ReadOnlyModelViewSet):
    """
    RBAC-guarded ViewSet for reviewing tenant audit trails.
    - Read (GET): Requires `audit.view_all` or `audit.view_staff`.
      Users with only `audit.view_staff` (e.g. MANAGER) see staff operational actions only.
    - Writes (POST, PUT, PATCH, DELETE): Blocked at router/viewset level (ReadOnlyModelViewSet).
    - Scoping: Automatically scoped to request.user.shop via ShopScopedViewSetMixin.
    """
    queryset = AuditLog.objects.all().select_related('actor', 'shop')
    serializer_class = AuditLogSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission]
    required_permission = ('audit.view_all', 'audit.view_staff')
    filterset_class = AuditLogFilter
    search_fields = ['actor_username', 'target_id', 'action']
    ordering_fields = ['created_at']
    ordering = ['-created_at']

    def get_queryset(self):
        queryset = super().get_queryset()

        perms = get_request_permissions(self.request)
        if 'audit.view_all' not in perms:
            queryset = queryset.filter(actor__isnull=False).exclude(actor__role=User.Role.OWNER)

        return queryset


class PosDeviceViewSet(ShopScopedViewSetMixin, viewsets.ReadOnlyModelViewSet):
    """
    POS Terminal Device Binding & Remote Revocation ViewSet:
    - POST /api/core/pos-devices/register/ (cashier/manager/owner when offline_mode_enabled)
    - GET  /api/core/pos-devices/ (OWNER / MANAGER only)
    - POST /api/core/pos-devices/{public_id}/revoke/ (OWNER / MANAGER only)
    """
    queryset = PosDevice.objects.all().select_related('registered_by', 'revoked_by')
    serializer_class = PosDeviceSerializer
    ordering_fields = ['device_code', 'created_at', 'last_seen_at']
    ordering = ['device_code', '-created_at']

    def get_permissions(self):
        if self.action == 'register':
            return [
                permissions.IsAuthenticated(),
                HasPermission.any_of('sales.pos_checkout', 'settings.manage_shop')(),
                HasActiveSubscription(),
            ]
        if self.action == 'revoke':
            return [
                permissions.IsAuthenticated(),
                IsShopOwnerOrManager(),
                HasActiveSubscription(),
            ]
        return [
            permissions.IsAuthenticated(),
            IsShopOwnerOrManager(),
        ]

    @action(detail=False, methods=['post'], url_path='register')
    def register(self, request):
        shop = request.user.shop
        shop_settings = ShopSettings.objects.filter(shop_id=shop.id).first()
        if not shop_settings or not shop_settings.offline_mode_enabled:
            raise PermissionDenied('Offline POS mode is disabled for this shop in Settings.')

        serializer = PosDeviceRegisterSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        client_device_uuid = serializer.validated_data['client_device_uuid']
        device_name = serializer.validated_data['device_name']

        now = timezone.now()
        grant_expires_at = now + timedelta(hours=72)

        with transaction.atomic():
            Shop.objects.select_for_update().get(pk=shop.pk)
            existing = (
                PosDevice.objects.select_for_update()
                .filter(shop=shop, client_device_uuid=client_device_uuid)
                .first()
            )
            if existing:
                if not existing.is_active:
                    return Response(
                        {
                            'detail': (
                                'This POS device has been revoked by an Owner or Manager. '
                                'Please register a new device session.'
                            ),
                            'code': 'DEVICE_REVOKED',
                        },
                        status=status.HTTP_403_FORBIDDEN,
                    )
                existing.device_name = device_name
                existing.offline_grant_expires_at = grant_expires_at
                existing.save(update_fields=['device_name', 'offline_grant_expires_at', 'last_seen_at', 'updated_at'])
                payload = PosDeviceSerializer(existing).data
                payload['server_time'] = now.isoformat()
                return Response(payload, status=status.HTTP_200_OK)

            # Generate sequential DEV01, DEV02, ... per shop safely inside shop lock
            existing_codes = list(
                PosDevice.objects.filter(shop=shop).values_list('device_code', flat=True)
            )
            max_num = 0
            for code in existing_codes:
                if isinstance(code, str) and code.startswith('DEV') and code[3:].isdigit():
                    max_num = max(max_num, int(code[3:]))
            next_num = max(max_num, len(existing_codes)) + 1
            device_code = f'DEV{next_num:02d}'

            device = PosDevice.objects.create(
                shop=shop,
                device_code=device_code,
                client_device_uuid=client_device_uuid,
                device_name=device_name,
                registered_by=request.user,
                is_active=True,
                offline_grant_expires_at=grant_expires_at,
            )

            log_audit_event(
                action='POS_DEVICE_REGISTERED',
                target_model='PosDevice',
                target_id=str(device.public_id),
                shop=shop,
                actor=request.user,
                after_state={
                    'device_code': device.device_code,
                    'device_name': device.device_name,
                    'client_device_uuid': str(device.client_device_uuid),
                    'offline_grant_expires_at': grant_expires_at.isoformat(),
                },
            )

            payload = PosDeviceSerializer(device).data
            payload['server_time'] = now.isoformat()
            return Response(payload, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='revoke')
    def revoke(self, request, public_id=None):
        device_obj = self.get_object()
        shop = request.user.shop
        reason = (request.data.get('reason') or '').strip()[:255]

        with transaction.atomic():
            device = PosDevice.objects.select_for_update().get(pk=device_obj.pk, shop=shop)
            if not device.is_active:
                return Response(PosDeviceSerializer(device).data, status=status.HTTP_200_OK)

            device.is_active = False
            device.revoked_by = request.user
            device.revoked_at = timezone.now()
            device.save(update_fields=['is_active', 'revoked_by', 'revoked_at', 'updated_at'])

            log_audit_event(
                action='POS_DEVICE_REVOKED',
                target_model='PosDevice',
                target_id=str(device.public_id),
                shop=shop,
                actor=request.user,
                before_state={'is_active': True, 'device_code': device.device_code},
                after_state={
                    'is_active': False,
                    'device_code': device.device_code,
                    'reason': reason,
                },
            )

        return Response(PosDeviceSerializer(device).data, status=status.HTTP_200_OK)


class CurrentUserView(APIView):
    """
    Endpoint for current authenticated user details: GET /api/auth/me/

    WHY:
    When a user refreshes the React web app or reopens the browser, the frontend
    sends its stored JWT to this endpoint to restore the active user session and
    confirm tenant status and feature flags.
    """
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(
        responses={200: UserMeSerializer},
        summary="Get active authenticated user and tenant profile"
    )
    def get(self, request, *args, **kwargs):
        serializer = UserMeSerializer(request.user)
        return Response(serializer.data, status=status.HTTP_200_OK)

    @extend_schema(
        request=UserLanguageSerializer,
        responses={200: UserMeSerializer},
        summary="Update current user's preferred UI language"
    )
    def patch(self, request, *args, **kwargs):
        serializer = UserLanguageSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = request.user
        new_lang = serializer.validated_data['preferred_language']
        if user.preferred_language != new_lang:
            user.preferred_language = new_lang
            user.save(update_fields=['preferred_language'])
        return Response(UserMeSerializer(user).data, status=status.HTTP_200_OK)


class ChangePasswordView(APIView):
    """
    Endpoint for authenticated users to change their password: POST /api/auth/change-password/
    Clears `must_change_password` flag and logs PASSWORD_CHANGED to AuditLog.
    """
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(
        request=ChangePasswordSerializer,
        responses={200: dict},
        summary="Change current user's password"
    )
    def post(self, request, *args, **kwargs):
        serializer = ChangePasswordSerializer(
            data=request.data,
            context={'request': request},
        )
        serializer.is_valid(raise_exception=True)

        user = request.user
        user.set_password(serializer.validated_data['new_password'])
        user.must_change_password = False
        user.save(update_fields=['password', 'must_change_password'])

        log_audit_event(
            action='PASSWORD_CHANGED',
            target_model='User',
            target_id=str(getattr(user, 'public_id', user.pk)),
            shop=getattr(user, 'shop', None),
            actor=user,
            actor_username=user.username,
            after_state={'force_reset_cleared': True},
        )

        return Response(
            {"message": "Password changed successfully."},
            status=status.HTTP_200_OK,
        )


class ManagerApprovalPinView(APIView):
    """
    Sets or clears a 4-8 digit Manager/Owner POS return approval PIN (`POST /api/auth/approval-pin/`).
    """
    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange]

    @extend_schema(
        request=ManagerApprovalPinSerializer,
        responses={200: dict},
        summary="Set or clear manager approval PIN for cashier returns",
    )
    def post(self, request, *args, **kwargs):
        user = request.user
        if user.role not in (User.Role.OWNER, User.Role.MANAGER):
            raise PermissionDenied("Only Owners and Managers can configure an approval PIN.")

        serializer = ManagerApprovalPinSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        pin = serializer.validated_data['pin']
        user.set_manager_approval_pin(pin)
        user.save(update_fields=['manager_approval_pin'])

        log_audit_event(
            action='MANAGER_APPROVAL_PIN_UPDATED',
            target_model='User',
            target_id=str(getattr(user, 'public_id', user.pk)),
            shop=getattr(user, 'shop', None),
            actor=user,
            actor_username=user.username,
            after_state={'has_manager_approval_pin': user.has_manager_approval_pin},
        )

        return Response(
            {
                'has_manager_approval_pin': user.has_manager_approval_pin,
                'message': (
                    'Approval PIN updated successfully.'
                    if user.has_manager_approval_pin
                    else 'Approval PIN cleared.'
                ),
            },
            status=status.HTTP_200_OK,
        )


class StaffViewSet(ShopScopedViewSetMixin, viewsets.ModelViewSet):
    """
    RBAC v2 Staff Management ViewSet at `/api/staff/`.
    - Scoped strictly to `request.user.shop` via `ShopScopedViewSetMixin` (`lookup_field = 'public_id'`).
    - Guarded by `staff.manage` OR `staff.manage_cashiers_only`.
    - Enforces anti-privilege-escalation, username immutability, race-safe last-OWNER lock,
      immediate token blacklisting on deactivate/password-reset, and 405 on DELETE.
    """
    queryset = User.objects.all().order_by('id')
    permission_classes = [permissions.IsAuthenticated, HasPermission, HasActiveSubscription]
    required_permission = ('staff.manage', 'staff.manage_cashiers_only')
    http_method_names = ['get', 'post', 'patch', 'delete', 'head', 'options']

    def get_serializer_class(self):
        if self.action == 'create':
            return StaffCreateSerializer
        if self.action in ('partial_update', 'update'):
            return StaffUpdateSerializer
        return StaffSerializer

    def get_queryset(self):
        queryset = super().get_queryset()
        perms = get_request_permissions(self.request)
        if self.action == 'list' and 'staff.manage' not in perms:
            queryset = queryset.filter(role=User.Role.CASHIER)
        return queryset

    def _assert_actor_can_touch_role(self, request, target_role: str):
        perms = get_request_permissions(request)
        if 'staff.manage' not in perms and target_role != User.Role.CASHIER:
            raise PermissionDenied("You are only authorized to manage CASHIER accounts.")
        if ROLE_HIERARCHY.get(target_role, 0) > ROLE_HIERARCHY.get(request.user.role, 0):
            raise PermissionDenied("Cannot assign or manage a role higher than your own.")

    def create(self, request, *args, **kwargs):
        serializer = StaffCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        target_role = data['role']
        self._assert_actor_can_touch_role(request, target_role)

        shop = request.user.shop
        temp_password = generate_temp_password()

        staff_user = None
        with transaction.atomic():
            locked_shop = Shop.objects.select_for_update().get(pk=shop.pk)
            active_staff_count = User.objects.filter(shop=locked_shop, is_active=True).count()
            if active_staff_count >= locked_shop.max_staff:
                raise ValidationError({
                    "detail": (
                        f"Staff quota limit reached ({active_staff_count}/{locked_shop.max_staff}). "
                        "Please upgrade your plan to add more staff members."
                    )
                })

            for _ in range(5):
                username = generate_staff_username(data['first_name'])
                try:
                    with transaction.atomic():
                        staff_user = User.objects.create_user(
                            username=username,
                            email=data.get('email', ''),
                            password=temp_password,
                            first_name=data['first_name'],
                            last_name=data.get('last_name', ''),
                            shop=locked_shop,
                            role=target_role,
                            must_change_password=True,
                        )
                    break
                except IntegrityError:
                    continue

        if staff_user is None:
            raise ValidationError({"detail": "Unable to allocate a unique username. Please retry."})

        log_audit_event(
            action='STAFF_CREATED',
            target_model='User',
            target_id=str(staff_user.public_id),
            shop=shop,
            actor=request.user,
            after_state={
                'username': staff_user.username,
                'role': staff_user.role,
                'first_name': staff_user.first_name,
                'last_name': staff_user.last_name,
                'force_reset_set': True,
            },
        )

        response_data = StaffSerializer(staff_user).data
        response_data['temporary_password'] = temp_password
        return Response(response_data, status=status.HTTP_201_CREATED)

    def retrieve(self, request, *args, **kwargs):
        target_user = self.get_object()
        self._assert_actor_can_touch_role(request, target_user.role)
        return Response(StaffSerializer(target_user).data, status=status.HTTP_200_OK)

    def partial_update(self, request, *args, **kwargs):
        target_user = self.get_object()
        self._assert_actor_can_touch_role(request, target_user.role)

        serializer = StaffUpdateSerializer(target_user, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        validated = serializer.validated_data

        new_role = validated.get('role', target_user.role)
        old_role = target_user.role

        if new_role != old_role:
            if target_user.id == request.user.id:
                raise ValidationError({"role": "You cannot change your own role."})
            self._assert_actor_can_touch_role(request, new_role)

        shop = request.user.shop
        with transaction.atomic():
            if old_role == User.Role.OWNER and new_role != User.Role.OWNER:
                active_owners = list(
                    User.objects.select_for_update()
                    .filter(shop=shop, role=User.Role.OWNER, is_active=True)
                    .order_by('id')
                )
                if len(active_owners) <= 1:
                    raise ValidationError({
                        "detail": "Cannot demote or deactivate the last active owner of the shop."
                    })

            serializer.save()

        if old_role != target_user.role:
            log_audit_event(
                action='STAFF_ROLE_CHANGED',
                target_model='User',
                target_id=str(target_user.public_id),
                shop=shop,
                actor=request.user,
                before_state={'role': old_role},
                after_state={'role': target_user.role},
            )

        return Response(StaffSerializer(target_user).data, status=status.HTTP_200_OK)

    def destroy(self, request, *args, **kwargs):
        return Response(
            {"detail": "Staff accounts cannot be deleted. Use deactivate instead."},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    @action(detail=True, methods=['post'], url_path='deactivate')
    def deactivate(self, request, public_id=None):
        target_user = self.get_object()
        self._assert_actor_can_touch_role(request, target_user.role)

        shop = request.user.shop
        with transaction.atomic():
            locked_target = User.objects.select_for_update().get(id=target_user.id, shop=shop)
            if locked_target.role == User.Role.OWNER and locked_target.is_active:
                active_owners = list(
                    User.objects.select_for_update()
                    .filter(shop=shop, role=User.Role.OWNER, is_active=True)
                    .order_by('id')
                )
                if len(active_owners) <= 1:
                    raise ValidationError({
                        "detail": "Cannot demote or deactivate the last active owner of the shop."
                    })

            locked_target.is_active = False
            locked_target.save(update_fields=['is_active'])

        blacklist_user_refresh_tokens(locked_target)

        log_audit_event(
            action='STAFF_DEACTIVATED',
            target_model='User',
            target_id=str(locked_target.public_id),
            shop=shop,
            actor=request.user,
            before_state={'is_active': True},
            after_state={'is_active': False},
        )

        return Response(StaffSerializer(locked_target).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='reactivate')
    def reactivate(self, request, public_id=None):
        target_user = self.get_object()
        self._assert_actor_can_touch_role(request, target_user.role)

        shop = request.user.shop
        with transaction.atomic():
            locked_shop = Shop.objects.select_for_update().get(pk=shop.pk)
            if not target_user.is_active:
                active_staff_count = User.objects.filter(shop=locked_shop, is_active=True).count()
                if active_staff_count >= locked_shop.max_staff:
                    raise ValidationError({
                        "detail": (
                            f"Staff quota limit reached ({active_staff_count}/{locked_shop.max_staff}). "
                            "Cannot reactivate user without upgrading your plan."
                        )
                    })
            target_user.is_active = True
            target_user.save(update_fields=['is_active'])

        log_audit_event(
            action='STAFF_REACTIVATED',
            target_model='User',
            target_id=str(target_user.public_id),
            shop=shop,
            actor=request.user,
            before_state={'is_active': False},
            after_state={'is_active': True},
        )

        return Response(StaffSerializer(target_user).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='reset-password')
    def reset_password(self, request, public_id=None):
        target_user = self.get_object()
        self._assert_actor_can_touch_role(request, target_user.role)

        temp_password = generate_temp_password()
        target_user.set_password(temp_password)
        target_user.must_change_password = True
        target_user.save(update_fields=['password', 'must_change_password'])

        blacklist_user_refresh_tokens(target_user)

        log_audit_event(
            action='STAFF_PASSWORD_RESET',
            target_model='User',
            target_id=str(target_user.public_id),
            shop=request.user.shop,
            actor=request.user,
            after_state={
                'username': target_user.username,
                'force_reset_set': True,
            },
        )

        return Response(
            {
                'public_id': str(target_user.public_id),
                'username': target_user.username,
                'temporary_password': temp_password,
                'must_change_password': target_user.must_change_password,
            },
            status=status.HTTP_200_OK,
        )


class ShopSettingsView(generics.RetrieveUpdateAPIView):
    """
    Owner-only endpoint for viewing and updating ShopSettings (`GET` & `PATCH /api/core/shop-settings/`).
    """
    serializer_class = ShopSettingsSerializer
    permission_classes = [permissions.IsAuthenticated, HasPermission]
    required_permission = 'settings.manage_shop'
    http_method_names = ['get', 'patch', 'head', 'options']

    def get_object(self):
        settings_obj, _ = ShopSettings.objects.get_or_create(shop_id=self.request.user.shop_id)
        return settings_obj

    def perform_update(self, serializer):
        if getattr(self.request.user, 'role', None) != User.Role.OWNER:
            raise PermissionDenied("Only the Shop Owner may update shop configuration and UI mode.")
        instance = self.get_object()
        tracked_fields = (
            'managers_can_edit_products',
            'managers_can_view_cost_price',
            'managers_can_view_profit',
            'managers_can_manage_purchasing',
            'managers_can_manage_cashiers',
            'cashier_max_discount_pct',
            'tax_mode',
            'tax_rate_pct',
            'tax_label',
            'require_pos_shift',
            'enable_pos_customer_phone',
            'return_window_days',
            'require_manager_approval_for_returns',
            'whatsapp_supplier_alerts_enabled',
            'offline_mode_enabled',
            'allow_offline_credit_sales',
            'multi_unit_enabled',
            'price_lists_enabled',
            'qr_payments_enabled',
            'require_qr_reference',
            'block_sale_below_cost',
            'business_type',
            'ui_mode',
            'onboarding_completed',
            'enable_batch_expiry',
            'receipt_footer',
        )
        before_state = {field: getattr(instance, field) for field in tracked_fields}
        updated = serializer.save()
        after_state = {field: getattr(updated, field) for field in tracked_fields}

        log_audit_event(
            action='SHOP_SETTINGS_UPDATED',
            target_model='ShopSettings',
            target_id=str(self.request.user.shop.public_id),
            shop=self.request.user.shop,
            actor=self.request.user,
            before_state=before_state,
            after_state=after_state,
        )


class SubmitSubscriptionPaymentView(APIView):
    """
    Allows an authenticated Shop OWNER to submit a bank transfer reference
    for plan activation/upgrade (`POST /api/core/subscription/submit-payment/`).
    """
    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange, IsShopOwner]

    @extend_schema(
        request=SubmitSubscriptionPaymentSerializer,
        responses={200: ShopSerializer},
        summary="Submit bank transfer reference for SaaS plan activation",
    )
    def post(self, request, *args, **kwargs):
        shop = getattr(request.user, 'shop', None)
        if not shop or not shop.is_active:
            raise PermissionDenied("Active shop membership required.")

        serializer = SubmitSubscriptionPaymentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        coupon_code = (data.get('coupon_code') or '').strip().upper()

        with transaction.atomic():
            locked_shop = Shop.objects.select_for_update().get(pk=shop.pk)
            before_state = {
                'requested_plan': locked_shop.requested_plan,
                'billing_cycle': locked_shop.billing_cycle,
                'payment_reference': locked_shop.payment_reference,
                'applied_coupon': (
                    locked_shop.applied_coupon.code if locked_shop.applied_coupon else None
                ),
            }

            if coupon_code:
                if locked_shop.applied_coupon and locked_shop.applied_coupon.code == coupon_code:
                    pass
                elif locked_shop.applied_coupon is None:
                    coupon = (
                        PromoCoupon.objects.select_for_update()
                        .filter(code__iexact=coupon_code)
                        .first()
                    )
                    if not coupon or not coupon.is_active:
                        raise ValidationError({'coupon_code': 'Invalid or inactive promo code.'})
                    if coupon.redeemed_count >= coupon.max_redemptions:
                        raise ValidationError({
                            'coupon_code': 'All 50 Founders Launch Offer spots have been claimed.'
                        })
                    coupon.redeemed_count += 1
                    coupon.save(update_fields=['redeemed_count'])
                    locked_shop.applied_coupon = coupon
                    locked_shop.discount_percent = coupon.discount_percent
                    locked_shop.discount_ends_at = timezone.now() + timedelta(
                        days=coupon.duration_months * 30
                    )

            locked_shop.requested_plan = data['requested_plan']
            locked_shop.billing_cycle = data['billing_cycle']
            locked_shop.payment_reference = data['payment_reference']
            locked_shop.save(
                update_fields=[
                    'requested_plan',
                    'billing_cycle',
                    'payment_reference',
                    'applied_coupon',
                    'discount_percent',
                    'discount_ends_at',
                    'updated_at',
                ]
            )

            log_audit_event(
                action='SUBSCRIPTION_PAYMENT_SUBMITTED',
                target_model='Shop',
                target_id=str(locked_shop.public_id),
                shop=locked_shop,
                actor=request.user,
                actor_username=request.user.username,
                before_state=before_state,
                after_state={
                    'requested_plan': locked_shop.requested_plan,
                    'billing_cycle': locked_shop.billing_cycle,
                    'payment_reference': locked_shop.payment_reference,
                    'applied_coupon': (
                        locked_shop.applied_coupon.code if locked_shop.applied_coupon else None
                    ),
                },
            )

        return Response(ShopSerializer(locked_shop).data, status=status.HTTP_200_OK)


class PlatformShopListView(APIView):
    """
    Platform SuperAdmin dashboard API (`GET /api/platform/shops/`).
    Strictly requires `user.is_superuser == True` (regular tenant OWNERs receive 403).
    """
    permission_classes = [permissions.IsAuthenticated, IsPlatformSuperAdmin]

    @extend_schema(summary="List all tenant shops and SaaS overview metrics (SuperAdmin)")
    def get(self, request, *args, **kwargs):
        all_shops_qs = (
            Shop.objects.select_related('settings', 'applied_coupon')
            .prefetch_related(
                Prefetch(
                    'users',
                    queryset=User.objects.filter(role=User.Role.OWNER).order_by('id'),
                    to_attr='owner_users',
                )
            )
            .annotate(
                staff_count=Count('users', filter=Q(users__is_active=True), distinct=True),
                invoice_count=Count('sales_invoice_set', distinct=True),
            )
            .order_by('-created_at')
        )

        all_shops = list(all_shops_qs)
        total_shops = len(all_shops)
        active_shops = sum(
            1
            for s in all_shops
            if s.is_subscription_valid and s.subscription_status == Shop.SubscriptionStatus.ACTIVE
        )
        trial_shops = sum(
            1
            for s in all_shops
            if s.is_subscription_valid and s.subscription_status == Shop.SubscriptionStatus.TRIAL
        )
        expired_shops = sum(1 for s in all_shops if not s.is_subscription_valid)
        total_users = User.objects.count()
        total_invoices_system_wide = sum(s.invoice_count for s in all_shops)

        # Optional search and status filtering on the returned list while keeping top-level metrics accurate
        search = (request.query_params.get('search') or '').strip().lower()
        status_filter = (request.query_params.get('status') or '').strip().upper()

        filtered = all_shops
        if search:
            filtered = [
                s for s in filtered
                if search in s.name.lower()
                or search in (s.phone or '').lower()
                or any(
                    search in (o.email or '').lower()
                    or search in (o.username or '').lower()
                    or search in f"{o.first_name} {o.last_name}".lower()
                    for o in getattr(s, 'owner_users', [])
                )
            ]
        if status_filter:
            if status_filter == 'EXPIRED':
                filtered = [s for s in filtered if not s.is_subscription_valid]
            elif status_filter in (
                Shop.SubscriptionStatus.TRIAL,
                Shop.SubscriptionStatus.ACTIVE,
                Shop.SubscriptionStatus.SUSPENDED,
            ):
                filtered = [s for s in filtered if s.subscription_status == status_filter]

        serializer = PlatformShopSerializer(filtered, many=True)
        return Response(
            {
                'metrics': {
                    'total_shops': total_shops,
                    'active_shops': active_shops,
                    'trial_shops': trial_shops,
                    'expired_shops': expired_shops,
                    'total_users': total_users,
                    'total_invoices_system_wide': total_invoices_system_wide,
                },
                'shops': serializer.data,
            },
            status=status.HTTP_200_OK,
        )


class PlatformShopSubscriptionUpdateView(APIView):
    """
    Platform SuperAdmin shop plan & feature flag management endpoint:
    PATCH /api/platform/shops/{id}/subscription/
    """
    permission_classes = [permissions.IsAuthenticated, IsPlatformSuperAdmin]

    def _get_shop(self, shop_id: str) -> Shop:
        queryset = (
            Shop.objects.select_related('settings', 'applied_coupon')
            .prefetch_related(
                Prefetch(
                    'users',
                    queryset=User.objects.filter(role=User.Role.OWNER).order_by('id'),
                    to_attr='owner_users',
                )
            )
            .annotate(
                staff_count=Count('users', filter=Q(users__is_active=True), distinct=True),
                invoice_count=Count('sales_invoice_set', distinct=True),
            )
        )
        if str(shop_id).isdigit():
            return get_object_or_404(queryset, id=int(shop_id))
        return get_object_or_404(queryset, public_id=shop_id)

    @extend_schema(
        request=PlatformShopSubscriptionUpdateSerializer,
        responses={200: PlatformShopSerializer},
        summary="Update shop SaaS plan, dates, staff quota, and feature flags (SuperAdmin)",
    )
    def patch(self, request, shop_id: str, *args, **kwargs):
        serializer = PlatformShopSubscriptionUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        with transaction.atomic():
            shop = self._get_shop(shop_id)
            settings_obj, _ = ShopSettings.objects.get_or_create(shop=shop)

            before_state = {
                'plan_tier': shop.plan_tier,
                'subscription_status': shop.subscription_status,
                'trial_ends_at': shop.trial_ends_at.isoformat() if shop.trial_ends_at else None,
                'subscription_ends_at': (
                    shop.subscription_ends_at.isoformat() if shop.subscription_ends_at else None
                ),
                'max_staff': shop.max_staff,
                'has_credit_module': shop.enable_credit_module,
                'require_pos_shift': settings_obj.require_pos_shift,
            }

            shop_update_fields: list[str] = []
            now = timezone.now()

            if 'plan_tier' in data:
                shop.plan_tier = data['plan_tier']
                shop_update_fields.append('plan_tier')
            if 'billing_cycle' in data:
                shop.billing_cycle = data['billing_cycle']
                shop_update_fields.append('billing_cycle')
            if 'subscription_status' in data:
                shop.subscription_status = data['subscription_status']
                shop_update_fields.append('subscription_status')
            if 'trial_ends_at' in data:
                shop.trial_ends_at = data['trial_ends_at']
                shop_update_fields.append('trial_ends_at')
            if 'subscription_ends_at' in data:
                shop.subscription_ends_at = data['subscription_ends_at']
                shop_update_fields.append('subscription_ends_at')

            if 'extend_trial_days' in data:
                base = shop.trial_ends_at if shop.trial_ends_at and shop.trial_ends_at > now else now
                shop.trial_ends_at = base + timedelta(days=data['extend_trial_days'])
                if 'trial_ends_at' not in shop_update_fields:
                    shop_update_fields.append('trial_ends_at')
                if 'subscription_status' not in data:
                    shop.subscription_status = Shop.SubscriptionStatus.TRIAL
                    if 'subscription_status' not in shop_update_fields:
                        shop_update_fields.append('subscription_status')
                if 'plan_tier' not in data and shop.plan_tier not in (
                    Shop.PlanTier.TRIAL,
                    Shop.PlanTier.STARTER,
                    Shop.PlanTier.GROWTH,
                    Shop.PlanTier.BUSINESS_PRO,
                ):
                    shop.plan_tier = Shop.PlanTier.TRIAL
                    shop_update_fields.append('plan_tier')

            if 'extend_subscription_days' in data:
                base = (
                    shop.subscription_ends_at
                    if shop.subscription_ends_at and shop.subscription_ends_at > now
                    else now
                )
                shop.subscription_ends_at = base + timedelta(days=data['extend_subscription_days'])
                if 'subscription_ends_at' not in shop_update_fields:
                    shop_update_fields.append('subscription_ends_at')
                if 'subscription_status' not in data:
                    shop.subscription_status = Shop.SubscriptionStatus.ACTIVE
                    if 'subscription_status' not in shop_update_fields:
                        shop_update_fields.append('subscription_status')

            if (
                shop.subscription_status == Shop.SubscriptionStatus.ACTIVE
                and shop.plan_tier != Shop.PlanTier.TRIAL
                and shop.requested_plan
            ):
                shop.requested_plan = ''
                if 'requested_plan' not in shop_update_fields:
                    shop_update_fields.append('requested_plan')

            if data.get('clear_payment_request'):
                shop.requested_plan = ''
                shop.payment_reference = ''
                for f in ('requested_plan', 'payment_reference'):
                    if f not in shop_update_fields:
                        shop_update_fields.append(f)

            if 'max_staff' in data:
                shop.max_staff = data['max_staff']
                shop_update_fields.append('max_staff')
            if 'has_credit_module' in data:
                shop.enable_credit_module = data['has_credit_module']
                shop_update_fields.append('enable_credit_module')

            if shop_update_fields:
                shop_update_fields.append('updated_at')
                shop.save(update_fields=shop_update_fields)

            if 'require_pos_shift' in data:
                settings_obj.require_pos_shift = data['require_pos_shift']
                settings_obj.save(update_fields=['require_pos_shift', 'updated_at'])

            after_state = {
                'plan_tier': shop.plan_tier,
                'subscription_status': shop.subscription_status,
                'trial_ends_at': shop.trial_ends_at.isoformat() if shop.trial_ends_at else None,
                'subscription_ends_at': (
                    shop.subscription_ends_at.isoformat() if shop.subscription_ends_at else None
                ),
                'max_staff': shop.max_staff,
                'has_credit_module': shop.enable_credit_module,
                'require_pos_shift': settings_obj.require_pos_shift,
            }

            log_audit_event(
                action='PLATFORM_SUBSCRIPTION_UPDATED',
                target_model='Shop',
                target_id=str(shop.public_id),
                shop=shop,
                actor=request.user,
                actor_username=request.user.username,
                before_state=before_state,
                after_state=after_state,
            )

        refreshed = self._get_shop(shop_id)
        return Response(PlatformShopSerializer(refreshed).data, status=status.HTTP_200_OK)


class OnboardingTemplatesView(APIView):
    """
    Lists available data-driven starter business templates (`GET /api/core/onboarding/templates/`).
    """
    permission_classes = [permissions.IsAuthenticated, EnforcePasswordChange]

    @extend_schema(
        responses={200: dict},
        summary="List retail vertical onboarding starter templates",
    )
    def get(self, request, *args, **kwargs):
        templates = list_templates()
        return Response({'results': templates}, status=status.HTTP_200_OK)


class OnboardingApplyView(APIView):
    """
    Applies a starter template idempotently to the caller's shop (`POST /api/core/onboarding/apply/`).
    Strictly OWNER-only and scoped to `request.user.shop`.
    """
    permission_classes = [
        permissions.IsAuthenticated,
        EnforcePasswordChange,
        IsShopOwner,
        HasActiveSubscription,
    ]

    @extend_schema(
        request=OnboardingApplySerializer,
        responses={200: dict},
        summary="Apply business-type starter template to owner's shop",
    )
    def post(self, request, *args, **kwargs):
        from decimal import Decimal

        from inventory.models import Category, Product, ProductUnit, StockMovement, UnitOfMeasure

        shop = getattr(request.user, 'shop', None)
        if not shop or not shop.is_active:
            raise PermissionDenied("Active shop membership required.")

        serializer = OnboardingApplySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        business_type = data['business_type']
        include_samples = bool(data.get('include_samples', False))
        apply_recommended_flags = bool(data.get('apply_recommended_flags', True))
        mark_completed = bool(data.get('mark_completed', True))

        template = get_template(business_type)
        categories_created = 0
        units_created = 0
        samples_created = 0

        with transaction.atomic():
            locked_shop = Shop.objects.select_for_update().get(pk=shop.pk)
            settings_obj, _ = ShopSettings.objects.select_for_update().get_or_create(shop=locked_shop)

            settings_obj.business_type = business_type
            if apply_recommended_flags:
                flags = template.get('recommended_flags', {})
                if 'enable_credit_module' in flags:
                    locked_shop.enable_credit_module = bool(flags['enable_credit_module'])
                    locked_shop.save(update_fields=['enable_credit_module', 'updated_at'])
                if 'enable_batch_expiry' in flags:
                    settings_obj.enable_batch_expiry = bool(flags['enable_batch_expiry'])
                if 'require_pos_shift' in flags:
                    settings_obj.require_pos_shift = bool(flags['require_pos_shift'])
                if 'multi_unit_enabled' in flags:
                    settings_obj.multi_unit_enabled = bool(flags['multi_unit_enabled'])
                if 'price_lists_enabled' in flags:
                    settings_obj.price_lists_enabled = bool(flags['price_lists_enabled'])

            if not (settings_obj.receipt_footer or '').strip():
                settings_obj.receipt_footer = template.get('receipt_footer', '')[:255]

            if mark_completed:
                settings_obj.onboarding_completed = True

            settings_obj.save()

            # 1. Seed Categories idempotently
            cat_by_lower_name: dict[str, Category] = {
                c.name.strip().lower(): c
                for c in Category.objects.filter(shop=locked_shop, is_deleted=False)
            }
            for cat_def in template.get('categories', []):
                key = cat_def['name'].strip().lower()
                if key not in cat_by_lower_name:
                    cat = Category.objects.create(
                        shop=locked_shop,
                        name=cat_def['name'][:150],
                        description=cat_def.get('description', ''),
                    )
                    cat_by_lower_name[key] = cat
                    categories_created += 1

            # 2. Seed Units of Measure idempotently
            existing_uoms = {
                u.symbol.strip().lower(): u
                for u in UnitOfMeasure.objects.filter(shop=locked_shop, is_deleted=False)
            }
            for unit_def in template.get('units', []):
                key = unit_def['symbol'].strip().lower()
                if key not in existing_uoms:
                    uom = UnitOfMeasure.objects.create(
                        shop=locked_shop,
                        symbol=unit_def['symbol'][:20],
                        name=unit_def['name'][:60],
                        allow_decimal=bool(unit_def.get('allow_decimal', True)),
                    )
                    existing_uoms[key] = uom
                    units_created += 1

            # 3. Optional opt-in sample products (never duplicate if run twice)
            if include_samples:
                for prod_def in template.get('sample_products', []):
                    sku = (prod_def.get('sku') or '').strip()
                    name = prod_def['name'].strip()
                    exists = Product.objects.filter(
                        shop=locked_shop,
                        is_deleted=False,
                    ).filter(
                        Q(sku__iexact=sku) if sku else Q(name__iexact=name)
                    ).exists()
                    if exists:
                        continue

                    cat_obj = cat_by_lower_name.get(prod_def['category'].strip().lower())
                    qty = Decimal(str(prod_def.get('stock_quantity', '0.000')))
                    product = Product.objects.create(
                        shop=locked_shop,
                        category=cat_obj,
                        name=name[:255],
                        sku=sku[:64],
                        unit_of_measure=(prod_def.get('unit_of_measure') or 'pcs')[:20],
                        cost_price=Decimal(str(prod_def.get('cost_price', '0.00'))),
                        selling_price=Decimal(str(prod_def['selling_price'])),
                        reorder_level=Decimal(str(prod_def.get('reorder_level', '5.000'))),
                        stock_quantity=qty,
                        is_sample=True,
                    )
                    if qty > Decimal('0.000'):
                        StockMovement.objects.create(
                            shop=locked_shop,
                            product=product,
                            movement_type=StockMovement.MovementType.INITIAL_STOCK,
                            quantity_change=qty,
                            balance_after=qty,
                            reference_type='OnboardingTemplate',
                            reference_id=str(product.public_id),
                            notes=f'Onboarding sample starter product ({business_type})',
                            performed_by=request.user,
                        )
                    samples_created += 1

                if settings_obj.multi_unit_enabled:
                    for unit_ex in template.get('sample_packaging_units', []):
                        sample_sku = (unit_ex.get('sku') or '').strip()
                        if not sample_sku:
                            continue
                        target_prod = Product.objects.filter(
                            shop=locked_shop,
                            is_deleted=False,
                            sku__iexact=sample_sku,
                        ).first()
                        if target_prod is None:
                            continue
                        unit_name = (unit_ex.get('name') or '').strip()[:60]
                        if not unit_name:
                            continue
                        if ProductUnit.objects.filter(
                            shop=locked_shop,
                            product=target_prod,
                            name__iexact=unit_name,
                        ).exists():
                            continue
                        factor_val = Decimal(str(unit_ex['conversion_factor']))
                        ProductUnit.objects.create(
                            shop=locked_shop,
                            product=target_prod,
                            name=unit_name,
                            conversion_factor=factor_val,
                        )

            log_audit_event(
                action='ONBOARDING_TEMPLATE_APPLIED',
                target_model='ShopSettings',
                target_id=str(locked_shop.public_id),
                shop=locked_shop,
                actor=request.user,
                after_state={
                    'business_type': business_type,
                    'include_samples': include_samples,
                    'categories_created': categories_created,
                    'units_created': units_created,
                    'samples_created': samples_created,
                    'onboarding_completed': settings_obj.onboarding_completed,
                },
            )

        locked_shop.refresh_from_db()
        return Response(
            {
                'message': 'Starter template applied successfully.',
                'business_type': business_type,
                'categories_created': categories_created,
                'units_created': units_created,
                'samples_created': samples_created,
                'shop': ShopSerializer(locked_shop).data,
            },
            status=status.HTTP_200_OK,
        )
