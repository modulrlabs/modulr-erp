from django.conf import settings
from django.db import DatabaseError, connection
from drf_spectacular.utils import extend_schema
from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView


class HealthCheckView(APIView):
    """
    Unauthenticated uptime and database connectivity probe: GET /api/health/.

    Security & Operational guarantees:
    - Exempt from JWT auth, subscription write-lock, and DRF rate throttling.
    - Returns no sensitive internal config, hostnames, or exception stack traces.
    - Executes a trivial `SELECT 1` database check and returns HTTP 503 if unavailable.
    """
    authentication_classes = ()
    permission_classes = (permissions.AllowAny,)
    throttle_classes = ()

    @extend_schema(
        summary="Public API and Database health check",
        responses={200: dict, 503: dict},
    )
    def get(self, request, *args, **kwargs):
        version = getattr(settings, 'APP_VERSION', '1.5.0')
        try:
            with connection.cursor() as cursor:
                cursor.execute('SELECT 1')
                cursor.fetchone()
        except DatabaseError:
            return Response(
                {
                    'status': 'error',
                    'db': 'error',
                    'version': version,
                },
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        return Response(
            {
                'status': 'ok',
                'db': 'ok',
                'version': version,
            },
            status=status.HTTP_200_OK,
        )
