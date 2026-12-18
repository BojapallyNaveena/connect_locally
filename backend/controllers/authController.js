import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User } from '../models/index.js';
import { getJwtSecret } from '../config/jwt.js';
import { createSupabaseClient } from '../config/supabase.js';
import { generateEmbedding, userToEmbedText } from '../rag/embeddings.js';
import { addItem } from '../rag/vectorStore.js';
import { dispatchN8nEvent } from '../services/n8nService.js';

const ALLOWED_ROLES = new Set(['student', 'worker', 'employer', 'ngo']);
const EMPLOYER_ROLES = new Set(['employer', 'ngo']);
const WORKER_ROLES = new Set(['worker', 'student']);

const indexUserForRag = async (user) => {
  if (!process.env.GEMINI_API_KEY) return;
  try {
    const text = userToEmbedText(user.toJSON());
    const embedding = await generateEmbedding(text);
    addItem({
      id: user.id,
      type: 'user',
      name: user.name,
      role: user.role,
      skills: user.skills,
      rating: user.rating,
      reviewsCount: user.reviewsCount,
      address: user.address,
      availability: user.availability,
      bio: user.bio?.slice(0, 200),
      lat: user.lat,
      lng: user.lng,
      indexedAt: new Date().toISOString()
    }, embedding);
    console.log(`[RAG] Auto-indexed user: ${user.name}`);
  } catch (indexError) {
    console.error('[RAG] Failed to auto-index user:', indexError.message);
  }
};

const signUserToken = (user) =>
  jwt.sign({ id: user.id, role: user.role }, getJwtSecret(), { expiresIn: '7d' });

const formatAuthUser = (user) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  role: user.role,
  isEmailVerified: user.isEmailVerified
});

const classifyOtpError = (err) => {
  const msg = err?.message || '';
  const code = err?.code || '';
  if (/expired/i.test(msg) && /invalid/i.test(msg)) {
    return {
      status: 400,
      code: 'OTP_INVALID_OR_EXPIRED',
      message: 'Invalid or expired 6-digit OTP code. Please check your code or click Resend OTP.'
    };
  }
  if (code === 'otp_expired' || /expired/i.test(msg)) {
    return {
      status: 400,
      code: 'OTP_EXPIRED',
      message: 'This OTP has expired. Please click Resend OTP to receive a new code.'
    };
  }
  if (/invalid|token|mismatch/i.test(msg)) {
    return {
      status: 400,
      code: 'OTP_INVALID',
      message: 'Invalid 6-digit OTP code. Please check your inbox and try again.'
    };
  }
  if (/rate|limit|security purposes/i.test(msg) || err?.status === 429) {
    return {
      status: 429,
      code: 'OTP_RATE_LIMITED',
      message: msg || 'Please wait before requesting another OTP.'
    };
  }
  return {
    status: 400,
    code: 'OTP_ERROR',
    message: msg || 'Email OTP verification failed.'
  };
};

const getRedirectUrl = (req) => {
  const origin = req.headers.origin;
  if (origin && /^https?:\/\/(localhost|127\.0\.0\.1|[\w.-]+\.vercel\.app)(:\d+)?$/i.test(origin)) {
    return `${origin}/verify-email`;
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}/verify-email`;
  }
  return 'http://localhost:5173/verify-email';
};

export const register = async (req, res) => {
  try {
    const { name, password, role, skills, location } = req.body;
    const email = req.body.email?.trim().toLowerCase();

    if (!name?.trim() || !email || !password) {
      return res.status(400).json({ message: 'Name, email, and password are required' });
    }
    if (password.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters' });
    }

    const supabaseClient = createSupabaseClient();
    if (!supabaseClient) {
      return res.status(500).json({ message: 'Supabase Auth is not configured on the server' });
    }

    // Check if user exists
    let user = await User.findOne({ where: { email } });
    if (user && user.isEmailVerified) {
      return res.status(400).json({ message: 'User already exists. Please sign in.' });
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);
    const safeRole = ALLOWED_ROLES.has(role) ? role : 'worker';

    if (user) {
      // Unverified account retrying registration: update details and resend signup OTP
      user.name = name.trim();
      user.password = hashedPassword;
      user.role = safeRole;
      if (skills) user.skills = skills;
      await user.save();

      const { error: resendErr } = await supabaseClient.auth.resend({
        type: 'signup',
        email,
        options: {
          emailRedirectTo: getRedirectUrl(req)
        }
      });

      if (resendErr) {
        const mapped = classifyOtpError(resendErr);
        return res.status(mapped.status).json({ message: mapped.message, code: mapped.code });
      }
    } else {
      const { data: authData, error: signUpErr } = await supabaseClient.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: getRedirectUrl(req),
          data: {
            name: name.trim(),
            role: safeRole
          }
        }
      });

      if (signUpErr) {
        const mapped = classifyOtpError(signUpErr);
        return res.status(mapped.status).json({ message: mapped.message, code: mapped.code });
      }

      // If Supabase already has an unconfirmed auth user (empty identities), resend signup OTP
      if (Array.isArray(authData?.user?.identities) && authData.user.identities.length === 0) {
        const { error: resendErr } = await supabaseClient.auth.resend({
          type: 'signup',
          email,
          options: {
            emailRedirectTo: getRedirectUrl(req)
          }
        });
        if (resendErr) {
          const mapped = classifyOtpError(resendErr);
          return res.status(mapped.status).json({ message: mapped.message, code: mapped.code });
        }
      }

      user = await User.create({
        name: name.trim(),
        email,
        password: hashedPassword,
        role: safeRole,
        skills: skills || [],
        lat: location?.coordinates?.[1] || null,
        lng: location?.coordinates?.[0] || null,
        isEmailVerified: false
      });
    }

    await dispatchN8nEvent({
      eventType: 'user.registered',
      idempotencyKey: `user.registered:${user.id}`,
      entityId: String(user.id),
      recipientEmail: user.email,
      payload: {
        userId: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        isEmailVerified: false,
        registeredAt: new Date().toISOString()
      }
    }).catch((err) => console.error('[n8n] user.registered dispatch error:', err.message));

    return res.status(201).json({
      message: 'Verification OTP sent to your email. Please enter the 6-digit code to activate your account.',
      requiresVerification: true,
      email: user.email,
      role: user.role
    });
  } catch (error) {
    console.error('Registration error detailed:', error);
    const isValidation =
      error.name === 'SequelizeValidationError' || error.name === 'SequelizeUniqueConstraintError';
    return res.status(isValidation ? 400 : 500).json({ 
      message: isValidation
        ? error.errors?.[0]?.message || 'Invalid registration data'
        : 'Server error during registration',
      error: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
};

export const verifyEmailOtp = async (req, res) => {
  try {
    const email = req.body.email?.trim().toLowerCase();
    const otp = req.body.otp?.toString().trim();
    const tokenHash = req.body.tokenHash?.toString().trim();
    const accessToken = req.body.accessToken?.toString().trim();

    const supabaseClient = createSupabaseClient();
    if (!supabaseClient) {
      return res.status(500).json({ message: 'Supabase Auth is not configured on the server' });
    }

    let verifiedSupaUser = null;

    if (accessToken) {
      const { data, error } = await supabaseClient.auth.getUser(accessToken);
      if (error || !data?.user?.email) {
        const mapped = classifyOtpError(error || { message: 'Invalid verification session' });
        return res.status(mapped.status).json({ message: mapped.message, code: mapped.code });
      }
      if (!data.user.email_confirmed_at && !data.user.confirmed_at) {
        return res.status(400).json({ message: 'Email address is not confirmed yet.' });
      }
      verifiedSupaUser = data.user;
    } else if (tokenHash) {
      const { data, error } = await supabaseClient.auth.verifyOtp({
        token_hash: tokenHash,
        type: 'signup'
      });
      if (error || !data?.user?.email) {
        const mapped = classifyOtpError(error || { message: 'Invalid verification link' });
        return res.status(mapped.status).json({ message: mapped.message, code: mapped.code });
      }
      verifiedSupaUser = data.user;
    } else {
      if (!email || !otp || !/^\d{6}$/.test(otp)) {
        return res.status(400).json({
          message: 'Please enter a valid email and 6-digit OTP code.',
          code: 'OTP_INVALID'
        });
      }

      const { data, error } = await supabaseClient.auth.verifyOtp({
        email,
        token: otp,
        type: 'signup'
      });

      if (error || !data?.user?.email) {
        const mapped = classifyOtpError(error || { message: 'Invalid OTP' });
        return res.status(mapped.status).json({ message: mapped.message, code: mapped.code });
      }
      verifiedSupaUser = data.user;
    }

    const verifiedEmail = verifiedSupaUser.email.toLowerCase();
    let user = await User.findOne({ where: { email: verifiedEmail } });

    if (!user) {
      const meta = verifiedSupaUser.user_metadata || {};
      const randomSecret = crypto.randomBytes(32).toString('hex');
      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(randomSecret, salt);
      const safeRole = ALLOWED_ROLES.has(meta.role) ? meta.role : 'worker';

      user = await User.create({
        name: meta.name || verifiedEmail.split('@')[0],
        email: verifiedEmail,
        password: hashedPassword,
        role: safeRole,
        skills: [],
        isEmailVerified: true
      });
    } else if (!user.isEmailVerified) {
      user.isEmailVerified = true;
      await user.save();
    }

    await indexUserForRag(user);

    await dispatchN8nEvent({
      eventType: 'user.verified',
      idempotencyKey: `user.verified:${user.id}`,
      entityId: String(user.id),
      recipientEmail: user.email,
      payload: {
        userId: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        isEmailVerified: true,
        verifiedAt: new Date().toISOString(),
        adminAlertEmail: process.env.ADMIN_ALERT_EMAIL || null
      }
    }).catch((err) => console.error('[n8n] user.verified dispatch error:', err.message));

    const token = signUserToken(user);

    return res.status(200).json({
      message: 'Email verified successfully!',
      token,
      user: formatAuthUser(user)
    });
  } catch (error) {
    console.error('Email OTP verification error:', error);
    return res.status(500).json({
      message: 'Server error during OTP verification',
      error: error.message
    });
  }
};

export const resendVerificationOtp = async (req, res) => {
  try {
    const email = req.body.email?.trim().toLowerCase();
    if (!email) {
      return res.status(400).json({ message: 'Email address is required' });
    }

    const user = await User.findOne({ where: { email } });
    if (user?.isEmailVerified) {
      return res.status(400).json({ message: 'This email is already verified. Please sign in.' });
    }

    const supabaseClient = createSupabaseClient();
    if (!supabaseClient) {
      return res.status(500).json({ message: 'Supabase Auth is not configured on the server' });
    }

    const { error } = await supabaseClient.auth.resend({
      type: 'signup',
      email,
      options: {
        emailRedirectTo: getRedirectUrl(req)
      }
    });

    if (error) {
      const mapped = classifyOtpError(error);
      return res.status(mapped.status).json({ message: mapped.message, code: mapped.code });
    }

    return res.status(200).json({
      message: 'A new 6-digit OTP has been sent to your email.'
    });
  } catch (error) {
    console.error('Resend OTP error:', error);
    return res.status(500).json({
      message: 'Server error while resending OTP',
      error: error.message
    });
  }
};

export const login = async (req, res) => {
  try {
    const email = req.body.email?.trim().toLowerCase();
    const { password, portalRole, switchToPortalRole } = req.body;

    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    // Check user
    const user = await User.findOne({ where: { email } });
    if (!user) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Check password
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Block unverified users from logging in
    if (!user.isEmailVerified) {
      return res.status(403).json({
        message: 'Your email is not verified yet. Please verify with the 6-digit OTP sent to your email.',
        requiresVerification: true,
        email: user.email
      });
    }

    if (portalRole === 'employer' && !EMPLOYER_ROLES.has(user.role)) {
      if (switchToPortalRole === true) {
        user.role = 'employer';
        await user.save();
        await indexUserForRag(user);
      } else {
        return res.status(403).json({
          message: `This email is registered as a ${user.role} account. Switch this account to Employer to post jobs and accept applicants, or sign in via Worker Login.`,
          roleMismatch: true,
          currentRole: user.role,
          expectedRole: 'employer'
        });
      }
    } else if (portalRole === 'worker' && !WORKER_ROLES.has(user.role)) {
      if (switchToPortalRole === true) {
        user.role = 'worker';
        await user.save();
        await indexUserForRag(user);
      } else {
        return res.status(403).json({
          message: `This email is registered as an ${user.role} account. Switch this account to Worker to apply for jobs, or sign in via Employer Login.`,
          roleMismatch: true,
          currentRole: user.role,
          expectedRole: 'worker'
        });
      }
    }

    // Create token
    const token = signUserToken(user);

    res.status(200).json({
      message: 'Login successful',
      token,
      user: formatAuthUser(user)
    });
  } catch (error) {
    console.error('Login error detailed:', error);
    res.status(500).json({ 
      message: 'Server error during login',
      error: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
};

export const switchRole = async (req, res) => {
  try {
    const requestedRole = req.body.role?.trim().toLowerCase();
    if (!requestedRole || !ALLOWED_ROLES.has(requestedRole)) {
      return res.status(400).json({
        message: 'Invalid role. Allowed roles: worker, student, employer, ngo.'
      });
    }

    const user = await User.findByPk(req.user.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    user.role = requestedRole;
    await user.save();
    await indexUserForRag(user);

    const token = signUserToken(user);
    return res.status(200).json({
      message: `Switched account role to ${requestedRole}`,
      token,
      user: formatAuthUser(user)
    });
  } catch (error) {
    console.error('Switch role error:', error);
    return res.status(500).json({ message: 'Failed to switch role' });
  }
};

export const getProfile = async (req, res) => {
  try {
    const user = await User.findByPk(req.user.id, {
      attributes: { exclude: ['password'] }
    });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    res.status(200).json(user);
  } catch (error) {
    console.error('Profile fetch error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};
export const updateProfile = async (req, res) => {
  try {
    const { name, address, skills, bio, profileImage, phoneNumber, aadharNumber } = req.body;
    const user = await User.findByPk(req.user.id);
    
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Update fields
    if (name) user.name = name;
    if (address) {
      user.address = address;
      // Try to extract lat/lng if address is "lat, lng" format
      const coords = address.split(',').map(s => parseFloat(s.trim()));
      if (coords.length === 2 && !isNaN(coords[0]) && !isNaN(coords[1])) {
        user.lat = coords[0];
        user.lng = coords[1];
      }
    }
    if (bio !== undefined) user.bio = bio;
    if (profileImage !== undefined) user.profileImage = profileImage;
    if (phoneNumber) user.phoneNumber = phoneNumber;
    if (aadharNumber) {
      user.aadharNumber = aadharNumber;
      user.isAadharVerified = true;
    }
    
    // Skills handling (expecting comma-separated string or array)
    if (skills) {
      user.skills = Array.isArray(skills) ? skills : skills.split(',').map(s => s.trim());
    }

    await user.save();

    // Update RAG index as well if user was updated
    try {
      const text = userToEmbedText(user.toJSON());
      const embedding = await generateEmbedding(text);
      addItem({
        id: user.id,
        type: 'user',
        name: user.name,
        role: user.role,
        skills: user.skills,
        rating: user.rating,
        reviewsCount: user.reviewsCount,
        address: user.address,
        availability: user.availability,
        bio: user.bio?.slice(0, 200),
        lat: user.lat,
        lng: user.lng,
        indexedAt: new Date().toISOString()
      }, embedding);
    } catch (err) {
      console.warn('[RAG] Index update failed during profile update:', err.message);
    }

    res.status(200).json({ message: 'Profile updated successfully', user });
  } catch (error) {
    console.error('Profile update error:', error);
    res.status(500).json({ message: 'Server error during profile update' });
  }
};

export const getPublicProfile = async (req, res) => {
  try {
    const user = await User.findByPk(req.params.id, {
      attributes: ['id', 'name', 'role', 'profileImage', 'rating', 'address']
    });
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.status(200).json(user);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

export const sendOTP = async (req, res) => {
  try {
    const { type, aadharNumber, phoneNumber } = req.body;
    const user = await User.findByPk(req.user.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (type === 'aadhar' || type === 'email' || type === 'phone') {
      if (type === 'aadhar') {
        const cleanAadhar = aadharNumber?.toString().replace(/\s+/g, '');
        if (!cleanAadhar || !/^\d{12}$/.test(cleanAadhar)) {
          return res.status(400).json({ message: 'Please enter a valid 12-digit Aadhaar number' });
        }
      }

      if (type === 'phone' && phoneNumber && !user.phoneNumber) {
        user.phoneNumber = phoneNumber.toString().trim();
        await user.save();
      }

      const supabaseClient = createSupabaseClient();
      if (!supabaseClient) {
        return res.status(500).json({ message: 'Supabase Auth is not configured on the server' });
      }

      const { error } = await supabaseClient.auth.signInWithOtp({
        email: user.email,
        options: {
          shouldCreateUser: true
        }
      });

      if (error) {
        const mapped = classifyOtpError(error);
        return res.status(mapped.status).json({ message: mapped.message, code: mapped.code });
      }

      return res.status(200).json({
        message: `A 6-digit verification OTP has been sent to ${user.email}`,
        email: user.email
      });
    }

    return res.status(400).json({ message: 'Unsupported verification type' });
  } catch (err) {
    console.error('Send OTP error:', err);
    return res.status(500).json({ message: 'Server error while sending OTP' });
  }
};

export const verifyOTP = async (req, res) => {
  try {
    const { type, aadharNumber, phoneNumber } = req.body;
    const otp = req.body.otp?.toString().trim();
    const user = await User.findByPk(req.user.id);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (type === 'aadhar' || type === 'email' || type === 'phone') {
      if (!otp || !/^\d{6}$/.test(otp)) {
        return res.status(400).json({
          message: 'Please enter the 6-digit OTP sent to your email.',
          code: 'OTP_INVALID'
        });
      }

      const supabaseClient = createSupabaseClient();
      if (!supabaseClient) {
        return res.status(500).json({ message: 'Supabase Auth is not configured on the server' });
      }

      const { error } = await supabaseClient.auth.verifyOtp({
        email: user.email,
        token: otp,
        type: 'email'
      });

      if (error) {
        const mapped = classifyOtpError(error);
        return res.status(mapped.status).json({ message: mapped.message, code: mapped.code });
      }

      if (type === 'aadhar') {
        const cleanAadhar = aadharNumber?.toString().replace(/\s+/g, '');
        if (cleanAadhar && /^\d{12}$/.test(cleanAadhar)) {
          user.aadharNumber = cleanAadhar;
        }
        user.isAadharVerified = true;
      } else if (type === 'phone') {
        if (phoneNumber && !user.phoneNumber) {
          user.phoneNumber = phoneNumber.toString().trim();
        }
        user.isPhoneVerified = true;
      } else {
        user.isEmailVerified = true;
      }
      user.otp = null;
      await user.save();

      const label = type === 'aadhar' ? 'Aadhaar' : type === 'phone' ? 'Phone' : 'Email';
      return res.status(200).json({
        message: `${label} verified successfully`,
        user: formatAuthUser(user)
      });
    }

    return res.status(400).json({ message: 'Unsupported verification type' });
  } catch (err) {
    console.error('Verify OTP error:', err);
    return res.status(500).json({ message: 'Server error during OTP verification' });
  }
};
