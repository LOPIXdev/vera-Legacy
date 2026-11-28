<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_Activator {

	public static function activate() {
		VERA_Bridge_Roles::create_roles();
		VERA_Bridge_Roles::add_capabilities_to_admin();
		VERA_Bridge_DB::create_tables();
		VERA_Bridge_Audit::log( 'plugin_activated', 'plugin', 'vera-bridge', [] );
	}

	public static function deactivate() {
		// Tables and roles are preserved on deactivation.
		VERA_Bridge_Audit::log( 'plugin_deactivated', 'plugin', 'vera-bridge', [] );
	}
}
