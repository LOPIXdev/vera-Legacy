<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_Roles {

	public static function create_roles() {
		if ( ! get_role( 'vera_root' ) ) {
			add_role( 'vera_root', 'VERA Root', [
				'read'                     => true,
				'vera_manage_system'       => true,
				'vera_manage_users'        => true,
				'vera_manage_access'       => true,
				'vera_view_all_users'      => true,
				'vera_view_assigned_users' => true,
				'vera_view_own_dashboard'  => true,
				'vera_view_audit_logs'     => true,
				'vera_submit_onboarding'   => true,
				'vera_view_admin_panel'    => true,
			] );
		}

		if ( ! get_role( 'vera_dietitian' ) ) {
			add_role( 'vera_dietitian', 'VERA Dietitian', [
				'read'                     => true,
				'vera_view_assigned_users' => true,
				'vera_view_own_dashboard'  => true,
				'vera_view_admin_panel'    => true,
				'vera_submit_onboarding'   => true,
			] );
		}

		if ( ! get_role( 'vera_user' ) ) {
			add_role( 'vera_user', 'VERA User', [
				'read'                    => true,
				'vera_view_own_dashboard' => true,
				'vera_submit_onboarding'  => true,
			] );
		}
	}

	public static function add_capabilities_to_admin() {
		$admin = get_role( 'administrator' );
		if ( ! $admin ) {
			return;
		}
		$caps = [
			'vera_manage_system',
			'vera_manage_users',
			'vera_manage_access',
			'vera_view_all_users',
			'vera_view_assigned_users',
			'vera_view_own_dashboard',
			'vera_view_audit_logs',
			'vera_submit_onboarding',
			'vera_view_admin_panel',
		];
		foreach ( $caps as $cap ) {
			if ( ! $admin->has_cap( $cap ) ) {
				$admin->add_cap( $cap );
			}
		}
	}
}
