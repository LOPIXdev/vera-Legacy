<?php
/**
 * Plugin Name: VERA Bridge
 * Plugin URI:
 * Description: Secure WordPress bridge for VERA user mapping, onboarding/application flow, access status and dashboard gating.
 * Version: 0.4.1
 * Author: VERA
 * Text Domain: vera-bridge
 * Requires at least: 6.0
 * Requires PHP: 8.0
 */

defined( 'ABSPATH' ) || exit;

define( 'VERA_BRIDGE_VERSION',     '0.4.1' );
define( 'VERA_BRIDGE_PLUGIN_FILE', __FILE__ );
define( 'VERA_BRIDGE_PLUGIN_DIR',  plugin_dir_path( __FILE__ ) );
define( 'VERA_BRIDGE_PLUGIN_URL',  plugin_dir_url( __FILE__ ) );

$vera_includes = [
	'class-vera-bridge-security.php',
	'class-vera-bridge-audit.php',
	'class-vera-bridge-db.php',
	'class-vera-bridge-roles.php',
	'class-vera-bridge-activator.php',
	'class-vera-bridge-pages.php',
	'class-vera-bridge-applications.php',
	'class-vera-bridge-client.php',
	'class-vera-bridge-mappings.php',
	'class-vera-bridge-statuses.php',
	'class-vera-bridge-admin.php',
	'class-vera-bridge-shortcodes.php',
	'class-vera-bridge.php',
];

foreach ( $vera_includes as $file ) {
	$path = VERA_BRIDGE_PLUGIN_DIR . 'includes/' . $file;
	if ( file_exists( $path ) ) {
		require_once $path;
	}
}

register_activation_hook( VERA_BRIDGE_PLUGIN_FILE, [ 'VERA_Bridge_Activator', 'activate' ] );
register_deactivation_hook( VERA_BRIDGE_PLUGIN_FILE, [ 'VERA_Bridge_Activator', 'deactivate' ] );

add_action( 'plugins_loaded', function () {
	VERA_Bridge_Roles::create_roles();
	VERA_Bridge_DB::create_tables();
	VERA_Bridge::get_instance();
} );
